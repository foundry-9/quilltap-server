/**
 * A caption that is changed is changed everywhere (refactor 5.1, S9.P5, L181).
 *
 * A picture kept in an album has its caption twice: as its link's `description`,
 * which the Library shows and edits, and as a sentence of its album record, which
 * the galleries, the photo tools and the search text are made from. Only the
 * first was written. A real instance.
 */

// `jest.setup.ts` answers a made-up vault and a made-up Uploads store for every suite.
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/user-uploads-bridge');

// Started and not waited for, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge';
import { importFiles } from '@/lib/import/quilltap-import/import-files';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import { getUserUploadsMountPointId } from '@/lib/instance-settings';
import { onDocumentWritten } from '@/lib/mount-index/db-store-events';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { linkFile } from '@/lib/mount-index/file-ops';
import { captionTargetAt, writeCaption } from '@/lib/mount-index/link-caption';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { syncMountPoint } from '@/lib/mount-index/sync';
import { listCharacterGallery, saveLinkToCharacterGallery } from '@/lib/photos/character-gallery-service';
import { parseKeptImageFrontmatter, sha256OfString } from '@/lib/photos/keep-image-markdown';
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album';
import { getUserGalleryEntry, listUserGallery, saveToUserGallery } from '@/lib/photos/user-gallery-service';
import { getRepositories } from '@/lib/repositories/factory';
import { startupState } from '@/lib/startup/startup-state';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { PATCH as PATCH_BLOB } from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route';
import { PATCH as PATCH_FILE } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';

const OLD = 'The quay at low tide';
const NEW = 'The harbor wall, with "gulls" (three of them).';

let instance: RealInstance;
let counter = 0;
let characterId: string;
let shelf: string;
let vault: string;
let uploads: string;
let picture: string;
const folders: string[] = [];

const repos = () => getRepositories();
const png = () => sharp({ create: { width: 32, height: 24, channels: 3, background: { r: counter * 9, g: 70, b: 40 } } }).png().toBuffer();
const makeStore = async (name: string): Promise<string> => (await repos().docMountPoints.create({
  name: `${name} ${counter}`, basePath: '', mountType: 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

const linkOf = async (linkId: string) => (await repos().docMountFileLinks.findByIdWithContent(linkId))!;
const chunkText = (linkId: string): string => (getRawMountIndexDatabase()!
  .prepare('SELECT content FROM doc_mount_chunks WHERE linkId = ? ORDER BY chunkIndex').pluck().all(linkId) as string[]).join('\n');

type Kept = { linkId: string; mountPointId: string; relativePath: string };
const saveToShelf = async (caption: string | null = OLD, tags = ['harbor']): Promise<Kept> => ({
  ...await saveImageToAlbum({ mountPointId: shelf, fileId: picture, caption, tags, attribution: { name: 'You', id: 'user-1', role: 'user' } }),
  mountPointId: shelf,
});
const saveToVault = async (caption: string | null = OLD): Promise<Kept> => ({
  ...await saveLinkToCharacterGallery({ characterId, sourceLinkId: picture, caption, repos: repos() }), mountPointId: vault,
});
const saveToMine = (caption: string | null = OLD): Promise<Kept> =>
  saveToUserGallery({ linkId: picture, caption, userId: SINGLE_USER_ID, repos: repos() });

type Patch = (kept: Kept, description: string) => Promise<number>;
const patchWith = (route: typeof PATCH_BLOB): Patch => async (kept, description) =>
  (await route(new Request('http://localhost:3000/api/v1/x', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description }),
  }), { params: Promise.resolve({ id: kept.mountPointId, path: kept.relativePath.split('/') }) } as never)).status;
const ROUTES: Array<[string, Patch]> = [['blobs', patchWith(PATCH_BLOB)], ['files', patchWith(PATCH_FILE as never)]];

/** The caption on the picture's card, and the one beside its place in the list of places it is in. */
const inUserGallery = async (kept: Kept) => {
  const { entries } = await listUserGallery({ userId: SINGLE_USER_ID, mountPointId: kept.mountPointId, repos: repos() });
  const entry = entries.find((one) => one.linkId === kept.linkId);
  return { list: entry?.caption, entry: entry?.linkSummary.linkers.find((linker) => linker.linkId === kept.linkId)?.caption };
};
const inCharacterGallery = async (kept: Kept) =>
  (await listCharacterGallery({ characterId, repos: repos() })).entries.find((entry) => entry.linkId === kept.linkId)?.caption;
const inPhotoTool = async (kept: Kept) => {
  const listed = await executeDocEditTool('list_images' as never, {} as never, { userId: SINGLE_USER_ID, characterId } as never);
  return (listed.result as { images: Array<{ uuid: string; caption: string | null }> }).images.find((image) => image.uuid === kept.linkId)?.caption;
};

beforeAll(async () => {
  instance = await startRealInstance('caption-everywhere', { template: true });
  const { users } = repos();
  if (!(await users.findById(SINGLE_USER_ID))) await users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  // The routes ask the start-up stand-in one thing jest.setup.ts leaves out.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  uploads = (await getUserUploadsMountPointId())!;
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  await Promise.all(folders.map((folder) => fs.rm(folder, { recursive: true, force: true })));
});

beforeEach(async () => {
  counter += 1;
  shelf = await makeStore('Harbor Notes');
  const cellar = await makeStore('Cellar');
  characterId = (await repos().characters.create({ name: `Ottoline ${counter}` } as never)).id;
  vault = (await getCharacterVaultStore(characterId))!.mountPointId;
  picture = (await storeMountFile({
    mountPointId: cellar, relativePath: 'quay.png', originalMimeType: 'image/png', enqueueEmbedding: false, data: await png(),
  })).linkId!;
  jest.mocked(enqueueEmbeddingJobsForMountPoint).mockClear();
});

describe.each(ROUTES)('L181: a caption changed through PATCH /%s', (_route, patch) => {
  it("reaches the user's gallery, and clearing it clears it there", async () => {
    const kept = await saveToShelf();
    expect(await inUserGallery(kept)).toEqual({ list: OLD, entry: OLD });
    expect(await patch(kept, NEW)).toBe(200);
    expect(await inUserGallery(kept)).toEqual({ list: NEW, entry: NEW });
    expect(await patch(kept, '')).toBe(200);
    expect(await inUserGallery(kept)).toEqual({ list: null, entry: null });
  });

  it("reaches the character's gallery, and clearing it clears it there", async () => {
    const kept = await saveToVault();
    expect(await inCharacterGallery(kept)).toBe(OLD);
    await patch(kept, NEW);
    expect(await inCharacterGallery(kept)).toBe(NEW);
    await patch(kept, '');
    expect(await inCharacterGallery(kept)).toBeNull();
  });

  it("reaches the photo tool's listing, and clearing it clears it there", async () => {
    const kept = await saveToVault();
    expect(await inPhotoTool(kept)).toBe(OLD);
    await patch(kept, NEW);
    expect(await inPhotoTool(kept)).toBe(NEW);
    await patch(kept, '');
    expect(await inPhotoTool(kept)).toBeNull();
  });

  it("reaches the picture's chunks, which are queued for embedding, and clearing it clears it there", async () => {
    const kept = await saveToShelf();
    expect(chunkText(kept.linkId)).toContain(OLD);
    jest.mocked(enqueueEmbeddingJobsForMountPoint).mockClear();
    await patch(kept, NEW);
    expect(chunkText(kept.linkId)).toContain(NEW);
    expect(chunkText(kept.linkId)).not.toContain(OLD);
    expect(jest.mocked(enqueueEmbeddingJobsForMountPoint).mock.calls).toEqual([[shelf]]);
    await patch(kept, '');
    expect(chunkText(kept.linkId)).not.toContain(NEW);
    expect(chunkText(kept.linkId)).toContain('saved this image at');
  });

  it('is announced for the store', async () => {
    const kept = await saveToShelf();
    const heard: unknown[] = [];
    const stop = onDocumentWritten((event) => { heard.push(event); });
    await patch(kept, NEW);
    stop();
    expect(heard).toEqual([{ mountPointId: shelf, relativePath: kept.relativePath }]);
  });
});

it('the rest of the record stays as it was, and its hash is that of the new text', async () => {
  const kept = await saveToShelf();
  const before = await linkOf(kept.linkId);
  await ROUTES[0][1](kept, NEW);
  const after = await linkOf(kept.linkId);
  expect(after.description).toBe(NEW);
  expect(after.extractedText).toBe(before.extractedText!.replace(OLD, NEW));
  expect(after.extractedTextSha256).toBe(sha256OfString(after.extractedText!));
  expect(after.plainTextLength).toBe(after.extractedText!.length);
  expect(parseKeptImageFrontmatter(after.extractedText)).toMatchObject({ tags: ['harbor'], linkedBy: 'You', linkedById: 'user-1', linkedByRole: 'user' });
});

describe.each(ROUTES)('a description shortened on an earlier version, which left the record alone: PATCH /%s', (_route, patch) => {
  it.each([
    ['the same first paragraph', 'First para.'], ['a new caption', 'A new caption'], ['none', ''], ['one word', 'Last'],
  ])('saving %s leaves nothing of the older caption anywhere', async (_what, caption) => {
    const older = 'First para.\n\nSecond para.';
    for (const kept of [await saveToShelf(older), await saveToVault(older)]) {
      await repos().docMountFileLinks.update(kept.linkId, { description: 'First para.' });
      expect(await patch(kept, caption)).toBe(200);
      const { extractedText, description } = await linkOf(kept.linkId);
      expect(description).toBe(caption);
      expect(extractedText).toMatch(caption ? new RegExp(`with this caption: ${caption}\\n$`) : /saved this image at \S+\.\n$/);
      expect((await inUserGallery(kept)).list).toBe(caption || null);
      if (kept.mountPointId === vault) {
        expect(await inCharacterGallery(kept)).toBe(caption || null);
        expect(await inPhotoTool(kept)).toBe(caption || null);
      }
      expect(chunkText(kept.linkId)).toContain(caption || 'saved this image at');
      expect(chunkText(kept.linkId)).not.toContain('Second para.');
    }
  });
});

it('a picture saved without a caption gets one', async () => {
  const kept = await saveToShelf(null);
  expect((await inUserGallery(kept)).list).toBeNull();
  await ROUTES[0][1](kept, NEW);
  expect((await inUserGallery(kept)).list).toBe(NEW);
});

it('a sync that brings a caption from disk changes the album, and one that clears it too', async () => {
  const kept = await saveToShelf();
  const target = await fs.mkdtemp(path.join(os.tmpdir(), 'caption-sync-'));
  folders.push(target);
  const sync = async () => syncMountPoint((await repos().docMountPoints.findById(shelf))!, {
    targetPath: target, dryRun: false, direction: 'both', prefer: 'newer', propagateDeletes: true, useManifest: true,
  });
  expect((await sync()).summary).toMatchObject({ failed: 0 });
  const sidecar = path.join(target, `${kept.relativePath}.description.md`);
  expect((await fs.readFile(sidecar, 'utf-8')).trim()).toBe(OLD);

  await fs.writeFile(sidecar, `${NEW}\n`);
  const later = new Date(Date.now() + 60_000);
  await fs.utimes(sidecar, later, later);
  expect((await sync()).summary).toMatchObject({ failed: 0, described: 1 });
  expect((await inUserGallery(kept)).list).toBe(NEW);
  expect(chunkText(kept.linkId)).toContain(NEW);

  await fs.rm(sidecar);
  expect((await sync()).summary).toMatchObject({ failed: 0 });
  expect((await linkOf(kept.linkId)).description).toBe('');
  expect((await inUserGallery(kept)).list).toBeNull();
  expect(chunkText(kept.linkId)).not.toContain(NEW);
});

it('an import that brings a caption for a picture that is here changes the album', async () => {
  const kept = await saveToMine();
  const link = await linkOf(kept.linkId);
  const bytes = (await repos().docMountBlobs.readDataByFileId(link.fileId))!;
  const now = new Date().toISOString();
  const warnings: string[] = [];
  await importFiles([], { conflictStrategy: 'overwrite', includeMemories: false } as never, repos(), createIdMappingState(), warnings, [{
    id: '3f0d2c5e-1c53-4a53-9d1e-0f4f0c6f1a01', fileName: 'quay.webp', originalFileName: 'quay.png', mimeType: 'image/webp', originalMimeType: 'image/png',
    fileType: 'blob', sha256: link.sha256, size: bytes.length, description: NEW, folder: null, storeKind: 'uploads', projectId: null,
    meta: { category: 'IMAGE', source: 'UPLOADED', width: null, height: null, tags: [], createdAt: now, updatedAt: now }, subjects: [], createdAt: now, updatedAt: now, dataBase64: bytes.toString('base64'),
  } as never]);
  // Said of every file that is here already.
  expect(warnings).toEqual([expect.stringContaining('already stored here')]);
  expect((await linkOf(kept.linkId)).description).toBe(NEW);
  expect((await getUserGalleryEntry(kept.linkId, repos()))?.caption).toBe(NEW);
  expect(chunkText(kept.linkId)).toContain(NEW);
  expect(uploads).toBe(kept.mountPointId);
});

it('a hard link of the picture keeps its own caption', async () => {
  const kept = await saveToShelf();
  await linkFile({ sourceMountPointId: shelf, sourcePath: kept.relativePath, destMountPointId: shelf, destPath: 'photos/again.webp' });
  const other = (await repos().docMountFileLinks.findByMountPointAndPath(shelf, 'photos/again.webp'))!;
  const before = { description: other.description, extractedText: other.extractedText, chunks: chunkText(other.id) };
  await ROUTES[0][1](kept, NEW);
  const after = await linkOf(other.id);
  expect({ description: after.description, extractedText: after.extractedText, chunks: chunkText(other.id) }).toEqual(before);
  expect(parseKeptImageFrontmatter((await linkOf(kept.linkId)).extractedText).caption).toBe(NEW);
});

it('a record somebody changed by hand, with no such sentence left in it, stays as it is; the caption is saved', async () => {
  const kept = await saveToShelf();
  const byHand = '---\ntags: []\nlinkedBy: You\n---\n\nMy own words about the quay.\n';
  await repos().docMountFileLinks.update(kept.linkId, { extractedText: byHand });
  expect(await ROUTES[0][1](kept, NEW)).toBe(200);
  expect(await linkOf(kept.linkId)).toMatchObject({ description: NEW, extractedText: byHand });
});

it('text read out of a file is no album record, whatever it says', async () => {
  const text = 'You saved this image at 2026-05-14T07:22:33.000Z with this caption: The quay';
  const { linkId } = await storeMountFile({
    mountPointId: shelf, relativePath: 'letter.pdf', data: Buffer.from('%PDF-1.4'), originalMimeType: 'application/pdf', enqueueEmbedding: false, extractText: false,
  });
  await repos().docMountFileLinks.update(linkId!, { extractedText: text });
  await ROUTES[0][1]({ linkId: linkId!, mountPointId: shelf, relativePath: 'letter.pdf' }, NEW);
  expect(await linkOf(linkId!)).toMatchObject({ description: NEW, extractedText: text });
});

it('the caption and the record are saved together or not at all', async () => {
  const kept = await saveToShelf();
  const before = await linkOf(kept.linkId);
  const db = getRawMountIndexDatabase()!;
  db.exec(`CREATE TEMP TRIGGER no_record BEFORE UPDATE OF extractedText ON doc_mount_file_links BEGIN SELECT RAISE(ABORT, 'no room'); END`);
  try {
    expect(await ROUTES[0][1](kept, NEW)).toBe(500);
  } finally {
    db.exec('DROP TRIGGER no_record');
  }
  expect(await linkOf(kept.linkId)).toEqual(before);
});

it('a caption that was saved is answered as saved when the search text cannot be made again', async () => {
  const kept = await saveToShelf();
  const spy = jest.spyOn(repos().docMountChunks, 'replaceForLink').mockRejectedValue(new Error('the index is locked'));
  try {
    expect(await ROUTES[0][1](kept, NEW)).toBe(200);
  } finally {
    spy.mockRestore();
  }
  expect((await inUserGallery(kept)).list).toBe(NEW);
});

it.each([['switched off', { enabled: false }], ['being converted', { conversionStatus: 'converting' }]])(
  'a caption is refused while its store is %s, and nothing changes', async (_state, state) => {
    const kept = await saveToShelf();
    const before = await linkOf(kept.linkId);
    await repos().docMountPoints.update(shelf, state as never);
    for (const [, patch] of ROUTES) expect(await patch(kept, NEW)).toBe(409);
    expect(await linkOf(kept.linkId)).toEqual(before);
  });

it('a caption meant for a drawing that has been replaced since is refused, and the new drawing has none', async () => {
  const draw = (r: number) => storeMountFile({
    mountPointId: shelf, relativePath: 'plan.svg', originalMimeType: 'image/svg+xml', collisionStrategy: 'overwrite', enqueueEmbedding: false,
    data: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><circle r="${r}"/></svg>`),
  });
  const { linkId } = await draw(4);
  const target = (await captionTargetAt(shelf, 'plan.svg', repos()))!;
  expect(target).toMatchObject({ linkId, blobId: null });
  expect((await draw(9)).linkId).toBe(linkId);
  await expect(writeCaption(target, NEW, repos())).rejects.toThrow('could not be saved');
  expect((await linkOf(linkId!)).description).toBe('');
  await writeCaption((await captionTargetAt(shelf, 'plan.svg', repos()))!, NEW, repos());
  expect((await linkOf(linkId!)).description).toBe(NEW);
});
