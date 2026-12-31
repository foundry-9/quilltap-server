/**
 * One path of a database store is a file or a folder, not both (S8.P7, L161).
 * On disk the system sees to it. A database store asked only its files about a
 * file and only its folders about a folder, so `Lore` could be both, and a file
 * could lie below another file. Such a store cannot be written out to a folder.
 *
 * A real instance. A pair that is there already is made by hand (`makePair`),
 * as an earlier version left it.
 */

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

// `jest.setup.ts` answers a made-up vault for every suite.
jest.unmock('@/lib/file-storage/character-vault-bridge');

// An ES module, and no font is read here.
jest.mock('fontkit', () => ({}));

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { createDocument, renameDocument, writeDocument } from '@/lib/documents/core';
import type { ResolvedPath } from '@/lib/doc-edit';
import { importDocumentStores } from '@/lib/import/quilltap-import/import-document-stores';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import { backfillFolderRowsForMountPoint, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { copyFile, deleteFile, linkFile, moveFile } from '@/lib/mount-index/file-ops';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { copyFolder, createFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { reserveNewUploadPath, storeMountFile, type StoreFileInput } from '@/lib/mount-index/store-file';
import { writeStoreFile } from '@/lib/mount-index/sync/apply-store';
import { projectArrayIntoVaultFolder } from '@/lib/mount-index/vault-projection';
import { deleteFolderInMount, renameFolderInMount } from '@/lib/wardrobe/vault-writes';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { collectScriptorium } from '@/lib/tools/almanack/phase4-scriptorium';
import { POST as MAKE_FOLDER } from '@/server/routes/v1/mount-points/[id]/folders/route';
import { POST as ATLAS } from '@/server/routes/v1/projects/[id]/atlas/route';
import { POST as DISGUISES } from '@/server/routes/v1/projects/[id]/disguises/route';
import { POST as INVENTORY } from '@/server/routes/v1/projects/[id]/inventory/route';
import { POST as SCENARIOS } from '@/server/routes/v1/projects/[id]/scenarios/route';
import { POST as WARDROBE } from '@/server/routes/v1/projects/[id]/wardrobe/route';
import { POST as TRANSFER } from '@/server/routes/v1/wardrobe/route';
import { POST as WARDROBE_PICTURES } from '@/server/routes/v1/wardrobe/[itemId]/images/route';
import { POST as CHARACTER_PHOTOS } from '@/server/routes/v1/characters/[id]/photos/route';
import { POST as AVATAR_ROLL } from '@/server/routes/v1/characters/[id]/avatar-rolls/[fileId]/route';
import { linkMetaForGenerated } from '@/lib/files/generated-file-row';
import { getCharacterVaultStore, writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album';
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store';
import { resolveScenarioLocation } from '@/lib/scenarios/location';

const TAKEN = { name: 'DatabaseStoreError', code: 'PATH_TAKEN' };

let instance: RealInstance;
let store: string;
let other: string;
let counter = 0;

const makeStore = async (name: string, basePath = '') => (await getRepositories().docMountPoints.create({
  name: `${name} ${counter}`, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;
const put = (mountPointId: string, relativePath: string, text = relativePath, more: Partial<StoreFileInput> = {}) =>
  storeMountFile({ mountPointId, relativePath, data: Buffer.from(text), enqueueEmbedding: false, extractText: false, ...more });
const filesOf = async (mountPointId: string) =>
  (await getRepositories().docMountFileLinks.findByMountPointId(mountPointId)).map((l) => l.relativePath).sort();
const foldersOf = async (mountPointId: string) =>
  (await getRepositories().docMountFolders.findByMountPointId(mountPointId)).map((f) => f.path).sort();
const textOf = async (mountPointId: string, relativePath: string) =>
  (await getRepositories().docMountDocuments.findByMountPointAndPath(mountPointId, relativePath))?.content ?? null;
/** A folder row beside a file of the same path, and a file below it. */
const makePair = async (mountPointId: string, at: string) => {
  const { docMountFolders, docMountFileLinks } = getRepositories();
  await put(mountPointId, at);
  const { id } = await docMountFolders.create({ mountPointId, parentId: null, name: at, path: at } as never);
  await put(mountPointId, 'waiting.md', 'below');
  const link = await docMountFileLinks.findByMountPointAndPath(mountPointId, 'waiting.md');
  await docMountFileLinks.moveLink(link!.id, { mountPointId, relativePath: `${at}/inner.md`, fileName: 'inner.md', folderId: id });
};
const resolved = (relativePath: string): ResolvedPath => ({
  absolutePath: '', scope: 'document_store', mountPointId: store, mountPointName: 'Shelf', mountType: 'database', relativePath,
} as ResolvedPath);
/** The refusal, with the files and folders of both stores as they were. */
const refused = async (work: () => Promise<unknown>, error: object = TAKEN) => {
  const state = async () => ({ files: await filesOf(store), folders: await foldersOf(store), otherFiles: await filesOf(other), otherFolders: await foldersOf(other) });
  const before = await state();
  await expect(work()).rejects.toMatchObject(error);
  expect(await state()).toEqual(before);
};

beforeAll(async () => {
  instance = await startRealInstance('file-or-folder', { template: true });
  const { users } = getRepositories();
  if (!(await users.findById(SINGLE_USER_ID))) {
    await users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  store = await makeStore('Shelf');
  other = await makeStore('Cellar');
});

describe('L161: a file is not put where a folder is', () => {
  beforeEach(async () => {
    await put(store, 'Lore/a.md');
    await put(store, 'map.pdf');
    await put(store, 'note.md');
  });

  it('by a move, in any letter case', async () => {
    await refused(() => moveFile({ sourceMountPointId: store, sourcePath: 'map.pdf', destMountPointId: store, destPath: 'Lore' }));
    await refused(() => moveFile({ sourceMountPointId: store, sourcePath: 'map.pdf', destMountPointId: store, destPath: 'lore' }));
  });

  it('by a move from another store', async () => {
    await put(other, 'plan.pdf');
    await refused(() => moveFile({ sourceMountPointId: other, sourcePath: 'plan.pdf', destMountPointId: store, destPath: 'Lore' }));
  });

  it('by a copy or a hard link', async () => {
    const ends = { sourceMountPointId: store, sourcePath: 'map.pdf', destMountPointId: store, destPath: 'Lore' };
    await refused(() => copyFile(ends));
    await refused(() => copyFile({ ...ends, force: true }));
    await refused(() => linkFile(ends));
  });

  it('by a move from a folder on disk, whose file stays', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'file-or-folder-'));
    try {
      const disk = await makeStore('Desk', root);
      await fs.writeFile(path.join(root, 'plan.pdf'), 'plan');
      await refused(() => moveFile({ sourceMountPointId: disk, sourcePath: 'plan.pdf', destMountPointId: store, destPath: 'Lore' }));
      expect(await fs.readFile(path.join(root, 'plan.pdf'), 'utf-8')).toBe('plan');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('by an upload or a text, with force too', async () => {
    await createFolder({ mountPointId: store, relativePath: 'Old.md' });
    for (const at of ['Lore', 'Old.md']) {
      await refused(() => put(store, at));
      await refused(() => put(store, at, 'new', { force: true }));
      await refused(() => put(store, at, 'new', { collisionStrategy: 'overwrite' }));
    }
    await refused(() => writeDatabaseDocument(store, 'Old.md', 'new'));
    await refused(() => writeDocument(resolved('Old.md'), 'new'));
    await refused(() => writeStoreFile(store, 'Old.md', Buffer.from('new'), {}));
    await refused(() => writeStoreFile(store, 'Lore', Buffer.from('new'), {}));
  });

  it('and an upload that may take another name takes one', async () => {
    await createFolder({ mountPointId: store, relativePath: 'Old.md' });
    expect((await put(store, 'Lore', 'x', { collisionStrategy: 'unique-suffix' })).relativePath).toBe('Lore (2)');
    expect((await put(store, 'Old.md', 'x', { collisionStrategy: 'unique-suffix' })).relativePath).toBe('Old (2).md');
  });

  it('and an item of a vault folder takes the next name', async () => {
    await createFolder({ mountPointId: store, relativePath: 'Prompts/Greeting.md' });
    await projectArrayIntoVaultFolder(store, 'Prompts', ['hello'], (content) => ({ fileName: 'Greeting.md', content }), 'character');
    expect(await textOf(store, 'Prompts/Greeting-1.md')).toBe('hello');
    expect(await filesOf(store)).not.toContain('Prompts/Greeting.md');
  });
});

describe('L161: a folder is not made where a file is', () => {
  beforeEach(async () => {
    await put(store, 'Lore');
    await put(store, 'Tales/b.md');
  });

  it('by the folder doors', async () => {
    await refused(() => createFolder({ mountPointId: store, relativePath: 'Lore' }));
    await refused(() => ensureFolderPath(store, 'lore'));
    await refused(() => ensureFolderPath(store, 'Lore/Inner/Deep'));
  });

  it('by the route, which says 409', async () => {
    jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
    Object.assign(startupState, { areMigrationsComplete: () => true });
    const answer = await MAKE_FOLDER(new Request('http://localhost:3000/api/v1/mount-points/x/folders', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'Lore' }),
    }), { params: Promise.resolve({ id: store }) } as never);
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({ error: expect.stringContaining('"Lore" is a file') });
  });

  it('by a folder that is moved or copied', async () => {
    await refused(() => moveFolder({ mountPointId: store, fromPath: 'Tales', toPath: 'Lore' }));
    await refused(() => moveFolder({ mountPointId: store, fromPath: 'Tales', toPath: 'Lore/Tales' }));
    await refused(() => copyFolder({ mountPointId: store, fromPath: 'Tales', toPath: 'Lore' }));
    await put(other, 'Songs/c.md');
    await refused(() => moveFolder({ mountPointId: other, fromPath: 'Songs', destMountPointId: store, toPath: 'Lore' }));
  });
});

describe('L161: an item folder is not put where a file is', () => {
  const mount = () => ({ mountPointId: store, scope: 'shared', characterId: null }) as unknown as Parameters<typeof renameFolderInMount>[0];
  beforeEach(async () => {
    await put(store, 'Wardrobe/Formal');
    await createFolder({ mountPointId: store, relativePath: 'Wardrobe/Old/Formal' });
  });

  it('by a rename, which is a conflict', async () => {
    await refused(() => renameFolderInMount(mount(), 'Old', 'Formal'), { name: 'WardrobeFolderConflictError' });
  });

  it('by a delete that sends its subfolders up, and nothing has moved then', async () => {
    await refused(() => deleteFolderInMount(mount(), 'Old'), { name: 'WardrobeFolderConflictError' });
  });
});

describe('L161: a route that files something there says 409 and why', () => {
  type Post = typeof WARDROBE;
  const FAMILIES: Array<[root: string, post: Post, item: object]> = [
    ['Wardrobe', WARDROBE, { title: 'Coat', types: ['top'] }],
    ['Inventory', INVENTORY, { name: 'Lamp' }],
    ['Atlas', ATLAS, { name: 'Harbor' }],
    ['Disguises', DISGUISES, { name: 'Pilot' }],
  ];
  let id: string;
  const makeProject = async (name: string) => {
    const project = await getRepositories().projects.create({ name: `${name} ${counter}` } as never);
    return { id: project.id, store: (await ensureOwnerOfficialStore('project', project.id, project.name))!.mountPointId };
  };
  const send = async (post: Post | typeof TRANSFER, action: string, body: object) => {
    const answer = await post(new Request(`http://localhost:3000/api/v1/x${action && `?action=${action}`}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ id }) } as never);
    return { status: answer.status, body: await answer.json() };
  };
  const refusal = (at: string) => ({ status: 409, body: { code: 'PATH_TAKEN', error: expect.stringContaining(`"${at}" is a file`) } });

  beforeEach(async () => {
    jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
    Object.assign(startupState, { areMigrationsComplete: () => true });
    ({ id, store } = await makeProject('Mill'));
    for (const [root] of FAMILIES) await put(store, `${root}/Formal`);
  });

  it.each(FAMILIES)('for a new folder of %s', async (root, post) => {
    const before = await foldersOf(store);
    for (const at of ['Formal', 'formal', 'Formal/Inner']) {
      expect(await send(post, 'create-folder', { path: at })).toMatchObject(refusal(`${root}/${at.split('/')[0]}`));
    }
    expect(await foldersOf(store)).toEqual(before);
  });

  it.each(FAMILIES)('for a new item of %s', async (root, post, item) => {
    const before = await filesOf(store);
    expect(await send(post, '', { ...item, folder: 'Formal' })).toMatchObject(refusal(`${root}/Formal`));
    expect(await filesOf(store)).toEqual(before);
    // The same item, where there is room.
    expect(await send(post, '', item)).toMatchObject({ status: 201 });
  });

  it('for a wardrobe item moved there, in its tier or from another', async () => {
    const itemId = (await send(WARDROBE, '', { title: 'Scarf', types: ['accessories'], folder: 'Winter' })).body.wardrobeItem.id;
    expect(await send(WARDROBE, 'move-items', { itemIds: [itemId], folder: 'Formal' })).toMatchObject(refusal('Wardrobe/Formal'));

    const quay = await makeProject('Quay');
    await put(quay.store, 'Wardrobe/Winter');
    const before = await filesOf(store);
    expect(await send(TRANSFER, 'move-to-tier', {
      itemId, source: { scope: 'project', id }, destination: { scope: 'project', id: quay.id },
    })).toMatchObject(refusal('Wardrobe/Winter'));
    expect(await filesOf(store)).toEqual(before);
  });

  it('for a scenario in a store that has a file named Scenarios', async () => {
    const { docMountFolders } = getRepositories();
    const row = await docMountFolders.findByMountPointAndPath(store, 'Scenarios');
    if (row) await docMountFolders.delete(row.id);
    await put(store, 'Scenarios');
    expect(await send(SCENARIOS, '', { filename: 'Dawn', body: 'Mist.' })).toMatchObject(refusal('Scenarios'));
  });

  it('and a scenario whose name a folder has is refused as one whose name a file has', async () => {
    await createFolder({ mountPointId: store, relativePath: 'Scenarios/Dawn.md' });
    await writeDatabaseDocument(store, 'Scenarios/Dusk.md', 'The lamps are lit.');
    expect(await send(SCENARIOS, '', { filename: 'Dawn', body: 'Mist.' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('already exists') } });
    const location = await resolveScenarioLocation('project', id, getRepositories());
    await expect(location!.rename('Scenarios/Dusk.md', 'dawn')).rejects.toMatchObject({ name: 'ScenarioConflictError' });
    expect(await textOf(store, 'Scenarios/Dusk.md')).toBe('The lamps are lit.');
  });
});

describe('L161: a picture is not saved to a store that has a file named photos', () => {
  const SAID = expect.stringContaining('"photos" is a file');
  const png = () => sharp({ create: { width: 32, height: 24, channels: 3, background: { r: counter, g: 20, b: 90 } } }).png().toBuffer();
  const answered = async (asked: Response | Promise<Response>) => {
    const answer = await asked;
    return { status: answer.status, body: await answer.json() };
  };
  const post = (url: string, body: BodyInit) => new Request(`http://localhost:3000${url}`, {
    method: 'POST', body, ...(typeof body === 'string' ? { headers: { 'content-type': 'application/json' } } : {}),
  });
  /** `photos` as a file, and no folder of the name. */
  const occupyPhotos = async (mountPointId: string) => {
    const { docMountFolders } = getRepositories();
    const row = await docMountFolders.findByMountPointAndPath(mountPointId, 'photos');
    if (row) await docMountFolders.delete(row.id);
    await put(mountPointId, 'photos');
  };

  beforeEach(() => {
    jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
    Object.assign(startupState, { areMigrationsComplete: () => true });
  });

  it('by the save that the chat, the item pictures and keep_image share, which says so', async () => {
    const { linkId } = await put(store, 'map.png', '', { data: await png() }) as unknown as { linkId: string };
    await occupyPhotos(other);
    await refused(() => saveImageToAlbum({ mountPointId: other, fileId: linkId, attribution: { name: 'Olive', id: null, role: 'user' } }),
      { code: 'NO_ROOM', message: SAID });
  });

  it("by an item's picture viewer, which does not hear that the picture is there already", async () => {
    const project = await getRepositories().projects.create({ name: `Loom ${counter}` } as never);
    await ensureOwnerOfficialStore('project', project.id, project.name);
    const made = await answered(WARDROBE(post('/api/v1/x', JSON.stringify({ title: 'Coat', types: ['top'] })), { params: Promise.resolve({ id: project.id }) } as never));
    const itemId = made.body.wardrobeItem.id;
    const pictures = (action: string, body: BodyInit) => answered(WARDROBE_PICTURES(
      post(`/api/v1/wardrobe/${itemId}/images?action=${action}&scope=project&id=${project.id}`, body), { params: Promise.resolve({ itemId }) } as never));
    const form = new FormData();
    form.set('file', new File([new Uint8Array(await png())], 'coat.png', { type: 'image/png' }));
    const uploaded = await pictures('upload', form);
    expect(uploaded).toMatchObject({ status: 201 });

    await occupyPhotos(other);
    const before = await filesOf(other);
    const answer = await pictures('save-to-store', JSON.stringify({ fileId: uploaded.body.current, mountPointId: other }));
    expect(answer).toMatchObject({ status: 400, body: { error: SAID } });
    expect(await filesOf(other)).toEqual(before);
  });

  it("by a character's album, for a stored picture and for an avatar roll", async () => {
    const character = await getRepositories().characters.create({ name: `Ottoline ${counter}` } as never);
    const vault = (await getCharacterVaultStore(character.id))!.mountPointId;
    const roll = await writeCharacterAvatarToVault({
      characterId: character.id, kind: 'history', filename: 'roll.png', content: await png(), contentType: 'image/png',
      ...linkMetaForGenerated({
        userId: SINGLE_USER_ID, linkedTo: [character.id], tags: [character.id], generationKey: `key-${counter}`, generation: { prompt: 'A portrait', model: 'm' },
      } as never),
    });
    await occupyPhotos(vault);
    const taken = { status: 409, body: { code: 'PATH_TAKEN', error: SAID } };
    expect(await answered(CHARACTER_PHOTOS(post('/api/v1/x', JSON.stringify({ linkId: roll.linkId })), { params: Promise.resolve({ id: character.id }) } as never))).toMatchObject(taken);
    for (const action of ['save-to-album', 'set-avatar']) {
      expect(await answered(AVATAR_ROLL(post(`/api/v1/x?action=${action}`, '{}'), { params: Promise.resolve({ id: character.id, fileId: roll.linkId }) } as never))).toMatchObject(taken);
    }
  });
});

describe('L161: a file is not put below a file', () => {
  beforeEach(async () => {
    await put(store, 'Lore.md');
    await put(store, 'note.md');
  });

  it('by any writer', async () => {
    const at = 'Lore.md/a.md';
    await refused(() => put(store, at));
    await refused(() => put(store, 'Lore.md/a.pdf'));
    await refused(() => writeDatabaseDocument(store, at, 'x'));
    await refused(() => moveFile({ sourceMountPointId: store, sourcePath: 'note.md', destMountPointId: store, destPath: at }));
    await refused(() => copyFile({ sourceMountPointId: store, sourcePath: 'note.md', destMountPointId: store, destPath: at }));
  });

  it('nor by one that looks for a free name, which would look for ever', async () => {
    await refused(() => put(store, 'Lore.md/a.md', 'x', { collisionStrategy: 'unique-suffix' }));
    await refused(() => put(store, 'Lore.md/a.pdf', 'x', { collisionStrategy: 'unique-suffix' }));
    await refused(() => reserveNewUploadPath(store, 'Lore.md/a.webp'));
  });

  it('nor by the document core, which does not call it "already there"', async () => {
    await refused(() => createDocument(resolved('Lore.md/a.md'), 'x'));
    await refused(() => renameDocument(resolved('note.md'), resolved('Lore.md/note.md')));
  });

  it('nor by a character\'s tool, which is told why', async () => {
    const context = { userId: SINGLE_USER_ID, chatId: '', operatorOverride: true } as unknown as Parameters<typeof executeDocEditTool>[2];
    const input = { scope: 'document_store', mount_point: `Shelf ${counter}`, path: 'Lore.md/a.md', content: 'x' };
    expect(await executeDocEditTool('doc_write_file', input, context)).toMatchObject({ success: false, error: expect.stringContaining('"Lore.md" is a file') });
    expect(await filesOf(store)).toEqual(['Lore.md', 'note.md']);
  });

  it('and says which part of the path is a file', async () => {
    await expect(put(store, 'Lore.md/Deep/a.md')).rejects.toThrow('"Lore.md" is a file');
  });
});

describe('a file that is moved is not in its own way', () => {
  const into = (name: string, destPath = `${name}/${name}`) =>
    ({ sourceMountPointId: store, sourcePath: name, destMountPointId: store, destPath });

  it.each(['notes.md', 'README'])('%s goes into a new folder of its own name', async (name) => {
    await put(store, name);
    await moveFile(into(name));
    expect(await filesOf(store)).toEqual([`${name}/${name}`]);
    expect(await foldersOf(store)).toEqual([name]);
  });

  it('by the document core too, in another letter case and further down', async () => {
    await put(store, 'notes.md');
    expect(await renameDocument(resolved('notes.md'), resolved('Notes.md/Deep/notes.md'))).toEqual({ ok: true });
    expect(await filesOf(store)).toEqual(['Notes.md/Deep/notes.md']);
    expect(await foldersOf(store)).toEqual(['Notes.md', 'Notes.md/Deep']);
  });

  it('but another file is, and so is the source of a copy or a hard link, which stays', async () => {
    await put(store, 'notes.md');
    await put(store, 'other.md');
    await refused(() => moveFile(into('other.md', 'notes.md/other.md')));
    await refused(() => copyFile(into('notes.md')));
    await refused(() => linkFile(into('notes.md')));
  });

  it('and a folder still does not go into itself', async () => {
    await put(store, 'a/b.md');
    await refused(() => moveFolder({ mountPointId: store, fromPath: 'a', toPath: 'a/a' }), { code: 'INVALID', message: expect.stringContaining('inside itself') });
  });
});

describe('a store that has such a pair already', () => {
  beforeEach(() => makePair(store, 'Lore.md'));

  it('takes a save of its files, a move away and a delete', async () => {
    await writeDatabaseDocument(store, 'Lore.md', 'newer');
    await writeDatabaseDocument(store, 'Lore.md/inner.md', 'newer below');
    await put(store, 'Lore.md', 'newest', { force: true });
    expect(await textOf(store, 'Lore.md')).toBe('newest');
    expect(await textOf(store, 'Lore.md/inner.md')).toBe('newer below');
    await moveFile({ sourceMountPointId: store, sourcePath: 'Lore.md/inner.md', destMountPointId: store, destPath: 'inner.md' });
    await deleteFile({ mountPointId: store, relativePath: 'Lore.md' });
    expect(await filesOf(store)).toEqual(['inner.md']);
    expect(await foldersOf(store)).toEqual(['Lore.md']);
  });

  it('takes nothing new in its folder until the file is renamed', async () => {
    const inside = (destPath: string) => ({ sourceMountPointId: store, sourcePath: 'Lore.md/inner.md', destMountPointId: store, destPath });
    await refused(() => put(store, 'Lore.md/new.md'));
    await refused(() => moveFile(inside('Lore.md/renamed.md')));
    await refused(() => createFolder({ mountPointId: store, relativePath: 'Lore.md/Deep' }));
    await moveFile({ sourceMountPointId: store, sourcePath: 'Lore.md', destMountPointId: store, destPath: 'Legend.md' });
    await put(store, 'Lore.md/new.md');
    await moveFile(inside('Lore.md/renamed.md'));
    await createFolder({ mountPointId: store, relativePath: 'Lore.md/Deep' });
    expect(await filesOf(store)).toEqual(['Legend.md', 'Lore.md/new.md', 'Lore.md/renamed.md']);
  });

  it('takes a rename and a delete of an uploaded file too', async () => {
    const { docMountFolders } = getRepositories();
    for (const at of ['Plan.pdf', 'Chart.pdf']) {
      await put(store, at);
      await docMountFolders.create({ mountPointId: store, parentId: null, name: at, path: at } as never);
    }
    await moveFile({ sourceMountPointId: store, sourcePath: 'Plan.pdf', destMountPointId: store, destPath: 'Plan 2.pdf' });
    await deleteFile({ mountPointId: store, relativePath: 'Chart.pdf' });
    expect(await filesOf(store)).toEqual(['Lore.md', 'Lore.md/inner.md', 'Plan 2.pdf']);
  });

  it('takes a change of the letter case only, of the file and of the folder', async () => {
    await moveFile({ sourceMountPointId: store, sourcePath: 'Lore.md', destMountPointId: store, destPath: 'LORE.md' });
    await moveFolder({ mountPointId: store, fromPath: 'Lore.md', toPath: 'LORE.md' });
    expect(await filesOf(store)).toEqual(['LORE.md', 'LORE.md/inner.md']);
  });

  it('takes a move of the folder to another path', async () => {
    await moveFolder({ mountPointId: store, fromPath: 'Lore.md', toPath: 'Legends' });
    expect(await filesOf(store)).toEqual(['Legends/inner.md', 'Lore.md']);
  });

  it('gets the missing folder of a file that is there back, and the file can be saved', async () => {
    const { docMountFolders } = getRepositories();
    const drop = async () => docMountFolders.delete((await docMountFolders.findByMountPointAndPath(store, 'Lore.md'))!.id);
    await drop();
    await writeDatabaseDocument(store, 'Lore.md/inner.md', 'again');
    expect(await textOf(store, 'Lore.md/inner.md')).toBe('again');
    await getRepositories().docMountFileLinks.update((await getRepositories().docMountFileLinks.findByMountPointAndPath(store, 'Lore.md/inner.md'))!.id, { folderId: null } as never);
    await docMountFolders.deleteByMountPointId(store);
    await backfillFolderRowsForMountPoint(store);
    expect(await foldersOf(store)).toEqual(['Lore.md']);
  });

  it('puts the files of its folder back when a move to another store fails part-way', async () => {
    await writeDatabaseDocument(other, 'keep.md', 'keep');
    const { docMountFileLinks } = getRepositories();
    const extra = await put(store, 'second.md', 'second');
    const folder = await getRepositories().docMountFolders.findByMountPointAndPath(store, 'Lore.md');
    await docMountFileLinks.moveLink(extra.linkId!, { mountPointId: store, relativePath: 'Lore.md/second.md', fileName: 'second.md', folderId: folder!.id });
    const links = Object.getPrototypeOf(docMountFileLinks) as { moveLink: (...args: unknown[]) => Promise<unknown> };
    const real = links.moveLink;
    let calls = 0;
    const spy = jest.spyOn(links, 'moveLink').mockImplementation(function (this: unknown, ...args: unknown[]) {
      calls += 1;
      if (calls === 2) return Promise.reject(new Error('disk I/O error'));
      return real.apply(this, args);
    });
    try {
      await expect(moveFolder({ mountPointId: store, fromPath: 'Lore.md', destMountPointId: other, toPath: 'Moved' })).rejects.toThrow('disk I/O error');
    } finally {
      spy.mockRestore();
    }
    expect(await filesOf(store)).toEqual(['Lore.md', 'Lore.md/inner.md', 'Lore.md/second.md']);
    expect(await filesOf(other)).toEqual(['keep.md']);
  });

  it('refuses at once to copy or move a folder that holds the pair to another store', async () => {
    await moveFolderOfPair();
    const { docMountFileLinks } = getRepositories();
    const before = (await docMountFileLinks.findByMountPointId(store)).length;
    for (const transfer of [copyFolder, moveFolder]) {
      await refused(() => transfer({ mountPointId: store, fromPath: 'Box', destMountPointId: other, toPath: 'Box' }));
    }
    expect((await docMountFileLinks.findByMountPointId(store)).length).toBe(before);
  });

  /** The pair, one folder down. */
  async function moveFolderOfPair() {
    const { docMountFileLinks } = getRepositories();
    await createFolder({ mountPointId: store, relativePath: 'Box' });
    await moveFolder({ mountPointId: store, fromPath: 'Lore.md', toPath: 'Box/Lore.md' });
    const file = await docMountFileLinks.findByMountPointAndPath(store, 'Lore.md');
    const box = await getRepositories().docMountFolders.findByMountPointAndPath(store, 'Box');
    await docMountFileLinks.moveLink(file!.id, { mountPointId: store, relativePath: 'Box/Lore.md', fileName: 'Lore.md', folderId: box!.id });
  }

  it('is named in the Almanack, and the next to a sound store is not', async () => {
    await put(other, 'Lore/a.md');
    const { mountPoints } = await collectScriptorium(SINGLE_USER_ID, 0);
    const mine = (mountPoints.sharedPaths ?? []).filter((row) => row.store === `Shelf ${counter}` || row.store === `Cellar ${counter}`);
    expect(mine).toEqual([{ store: `Shelf ${counter}`, path: 'Lore.md', filesBelow: 1 }]);
  });
});

it('a read that fails is not "nothing there"', async () => {
  await createFolder({ mountPointId: store, relativePath: 'Old.md' });
  // With its table away the folders cannot be read, and the soft finder says that none is there.
  const db = getRawMountIndexDatabase()!;
  db.exec('ALTER TABLE doc_mount_folders RENAME TO doc_mount_folders_away');
  try {
    expect(await getRepositories().docMountFolders.findByMountPointAndPath(store, 'Old.md')).toBeNull();
    await expect(writeDatabaseDocument(store, 'Old.md', 'x')).rejects.toMatchObject({ code: 'READ_FAILED' });
  } finally {
    db.exec('ALTER TABLE doc_mount_folders_away RENAME TO doc_mount_folders');
  }
  expect(await withStrictRepositoryFailures(() => filesOf(store))).toEqual([]);
});

describe('an import of a bundle', () => {
  const SOURCE = '00000000-0000-4000-8000-0000000000aa';
  const doc = (relativePath: string, content = relativePath) => ({
    mountPointId: SOURCE, relativePath, fileName: path.posix.basename(relativePath), fileType: 'markdown', content,
    contentSha256: '', plainTextLength: content.length, folderId: null,
  });
  const blob = (relativePath: string) => ({
    mountPointId: SOURCE, relativePath, originalFileName: path.posix.basename(relativePath), originalMimeType: 'application/pdf',
    storedMimeType: 'application/pdf', sha256: '', description: '', dataBase64: Buffer.from(relativePath).toString('base64'),
  });
  const folder = (folderPath: string) => ({ mountPointId: SOURCE, parentId: null, name: path.posix.basename(folderPath), path: folderPath });
  const bringIn = async (folders: object[], documents: object[], blobs: object[] = [], into?: string) => {
    const idMaps = createIdMappingState();
    const warnings: string[] = [];
    if (into) idMaps.mountPoints.set(SOURCE, into);
    await importDocumentStores(
      (into ? [] : [{ id: SOURCE, name: `Trunk ${counter}`, mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true }]) as never,
      folders, documents as never, blobs as never, [], { conflictStrategy: 'duplicate' } as never, getRepositories(), idMaps, warnings,
    );
    return { id: idMaps.mountPoints.get(SOURCE)!, warnings };
  };

  it('files the second of a pair under the next free name, and says so', async () => {
    const { id, warnings } = await bringIn([folder('Lore.md'), folder('Maps')], [doc('Lore.md'), doc('Lore.md/a.md')], [blob('Maps')]);
    expect(await filesOf(id)).toEqual(['Lore (2).md', 'Lore.md/a.md', 'Maps (2)']);
    expect(await foldersOf(id)).toEqual(['Lore.md', 'Maps']);
    expect(await textOf(id, 'Lore (2).md')).toBe('Lore.md');
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).toContain('Lore (2).md');
  });

  it('keeps the files below a file together, in a folder of the next free name', async () => {
    const { id, warnings } = await bringIn([], [doc('Lore.md'), doc('Lore.md/a.md'), doc('Lore.md/Deep/b.md')], [blob('Lore.md/c.pdf')]);
    expect(await filesOf(id)).toEqual(['Lore (2).md/Deep/b.md', 'Lore (2).md/a.md', 'Lore (2).md/c.pdf', 'Lore.md']);
    expect(warnings).toHaveLength(1);
  });

  it('does the same against the files a store already has, and leaves them alone', async () => {
    await put(store, 'Lore.md', 'mine');
    await put(store, 'Lore (2).md', 'mine too');
    const { warnings } = await bringIn([folder('Lore.md')], [doc('Lore.md/a.md')], [], store);
    expect(await filesOf(store)).toEqual(['Lore (2).md', 'Lore (3).md/a.md', 'Lore.md']);
    expect(await foldersOf(store)).toEqual(['Lore (3).md']);
    expect(await textOf(store, 'Lore.md')).toBe('mine');
    expect(warnings).toHaveLength(1);
  });

  it('does not take a disguise out of the folder that keeps it from the characters', async () => {
    await put(store, 'Disguises');
    const { warnings } = await bringIn([folder('Disguises')], [doc('Disguises/Mask.md')], [], store);
    expect(await filesOf(store)).toEqual(['Disguises']);
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).toContain('Failed to import document "Disguises/Mask.md"');
  });

  it('does the same for the uploads of a file that takes over the settings of a store and keeps its contents (S14.P9)', async () => {
    await put(store, 'Maps/harbor.md', 'mine');
    await put(store, 'Lore.md', 'mine too');
    const here = (await getRepositories().docMountPoints.findById(store))!;
    const warnings: string[] = [];
    await importDocumentStores(
      [{ ...here, mountType: 'filesystem', basePath: '/trunk/elsewhere' }] as never,
      [], [], [blob('Maps'), blob('Lore.md')].map((upload) => ({ ...upload, mountPointId: store })) as never, [],
      { conflictStrategy: 'overwrite' } as never, getRepositories(), createIdMappingState(), warnings,
    );
    expect(await filesOf(store)).toEqual(['Lore.md', 'Maps (2)', 'Maps/harbor.md']);
    expect(await textOf(store, 'Lore.md')).toBe('mine too');
    expect(warnings.join('\n')).toContain('Maps (2)');
    expect(warnings.join('\n')).toContain('1 upload(s) in the file were left out');
  });

  it('changes nothing in a bundle that has no such pair', async () => {
    const { id, warnings } = await bringIn([folder('Lore')], [doc('Lore/a.md'), doc('Lore.md')], [blob('Maps/m.pdf')]);
    expect(await filesOf(id)).toEqual(['Lore.md', 'Lore/a.md', 'Maps/m.pdf']);
    expect(warnings).toEqual([]);
  });
});
