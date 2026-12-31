/**
 * A picture saved to an album asks whether the album's store takes writes
 * (refactor 5.1, S8.P9, L171). The three album writers link the picture
 * themselves, beneath the doors that ask, so a store that was switched off or in
 * the middle of a conversion took it all the same. A real instance.
 */

// `jest.setup.ts` answers a made-up vault and a made-up Uploads store for every suite.
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/user-uploads-bridge');

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { linkMetaForGenerated } from '@/lib/files/generated-file-row';
import { getCharacterVaultStore, writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import { getGeneralMountPointId, getUserUploadsMountPointId } from '@/lib/instance-settings';
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { saveLinkToCharacterGallery } from '@/lib/photos/character-gallery-service';
import { listAllPhotoAlbumOptions, takesPictures, type PhotoAlbumOption } from '@/lib/photos/photo-album-options';
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album';
import { saveToUserGallery } from '@/lib/photos/user-gallery-service';
import { getRepositories } from '@/lib/repositories/factory';
import { startupState } from '@/lib/startup/startup-state';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { processSingleton } from '@/lib/utils/process-singleton';
import { POST as AVATAR_ROLL } from '@/server/routes/v1/characters/[id]/avatar-rolls/[fileId]/route';
import { POST as CHARACTER_PHOTOS } from '@/server/routes/v1/characters/[id]/photos/route';
import { handleGetPhotoAlbums } from '@/server/routes/v1/chats/[id]/actions/photo-albums';
import { POST as MY_PHOTOS } from '@/server/routes/v1/photos/route';

const OFF = { enabled: false };
const CONVERTING = { conversionStatus: 'converting' };
const WRITING_BACK = { conversionStatus: 'deconverting' };
const SAID = {
  off: expect.stringMatching(/^Cannot write to the document store ".+": the store is frozen\. Unfreeze it and try again\.$/),
  converting: expect.stringMatching(/^Cannot write to the document store ".+": it is being converted to a database-backed store\. Try again/),
  writingBack: expect.stringMatching(/^Cannot write to the document store ".+": it is being written back to a folder\. Try again/),
};

let instance: RealInstance;
let counter = 0;
let characterId: string;
let shelf: string;
let vault: string;
let uploads: string;
let picture: string;

const png = () => sharp({ create: { width: 32, height: 24, channels: 3, background: { r: counter * 9, g: 20, b: 90 } } }).png().toBuffer();

async function makeStore(name: string): Promise<string> {
  return (await getRepositories().docMountPoints.create({
    name: `${name} ${counter}`, basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

const put = (mountPointId: string, state: object) => getRepositories().docMountPoints.update(mountPointId, state as never);

/** The ids of everything a store's files are made of, in every store. */
const stored = () => Object.fromEntries(
  ['doc_mount_file_links', 'doc_mount_files', 'doc_mount_blobs', 'doc_mount_folders', 'doc_mount_chunks'].map((table) =>
    [table, getRawMountIndexDatabase()!.prepare(`SELECT id FROM ${table} ORDER BY id`).pluck().all()]),
);
const albumOf = async (mountPointId: string) =>
  (await getRepositories().docMountFileLinks.findByMountPointId(mountPointId)).filter((link) => link.relativePath.startsWith('photos/'));

const saveToShelf = (fileId = picture) =>
  saveImageToAlbum({ mountPointId: shelf, fileId, attribution: { name: 'You', id: 'user-1', role: 'user' } });
const saveToVault = () => saveLinkToCharacterGallery({ characterId, sourceLinkId: picture, repos: getRepositories() });
const saveToMine = () => saveToUserGallery({ linkId: picture, userId: SINGLE_USER_ID, repos: getRepositories() });

/** The three writers of `linkBlobContent` in `lib/photos`, and the store each saves to. */
const WRITERS: Array<[string, () => Promise<{ linkId: string }>, () => string]> = [
  ["a store's album", saveToShelf, () => shelf],
  ["a character's album", saveToVault, () => vault],
  ['My Photos', saveToMine, () => uploads],
];

beforeAll(async () => {
  instance = await startRealInstance('album-saves', { template: true });
  const { users } = getRepositories();
  if (!(await users.findById(SINGLE_USER_ID))) {
    await users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  // The routes ask the start-up stand-in one thing jest.setup.ts leaves out.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  uploads = (await getUserUploadsMountPointId())!;
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  shelf = await makeStore('Harbor Notes');
  const cellar = await makeStore('Cellar');
  characterId = (await getRepositories().characters.create({ name: `Ottoline ${counter}` } as never)).id;
  vault = (await getCharacterVaultStore(characterId))!.mountPointId;
  await put(uploads, { enabled: true, conversionStatus: 'idle' });
  picture = (await storeMountFile({
    mountPointId: cellar, relativePath: 'quay.png', originalMimeType: 'image/png', enqueueEmbedding: false, data: await png(),
  })).linkId!;
});

describe.each(WRITERS)('L171: %s', (_name, save, storeOf) => {
  it.each([
    ['being converted', CONVERTING, SAID.converting],
    ['being written back to a folder', WRITING_BACK, SAID.writingBack],
  ])('takes no picture while its store is %s, and nothing is stored', async (_state, state, message) => {
    await put(storeOf(), state);
    const before = stored();
    await expect(save()).rejects.toMatchObject({ name: 'StoreShutError', code: 'CONFLICT', message });
    expect(stored()).toEqual(before);

    // The refusal leaves nothing in the way of the next save.
    await put(storeOf(), { conversionStatus: 'idle' });
    const { linkId } = await save();
    expect((await albumOf(storeOf())).map((link) => link.id)).toContain(linkId);
  });
});

it.each(WRITERS)('L171: %s takes no picture while its store is switched off, and nothing is stored', async (_name, save, storeOf) => {
  await put(storeOf(), OFF);
  const before = stored();
  await expect(save()).rejects.toMatchObject({ name: 'StoreShutError', code: 'CONFLICT', message: SAID.off });
  expect(stored()).toEqual(before);
});

/** Start a save to the shelf and stop it just before it links its picture; and a picture of its own for the next. */
async function saveHeldInTheLock(): Promise<{ first: Promise<{ linkId: string }>; other: string; release: () => void; restore: () => void }> {
  const cellar = await makeStore('Second cellar');
  counter += 1;
  const other = (await storeMountFile({
    mountPointId: cellar, relativePath: 'pier.png', originalMimeType: 'image/png', enqueueEmbedding: false, data: await png(),
  })).linkId!;
  const links = getRepositories().docMountFileLinks;
  const link = links.linkBlobContent.bind(links);
  let reached = () => {};
  let release = () => {};
  const writing = new Promise<void>((resolve) => { reached = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const spy = jest.spyOn(links, 'linkBlobContent').mockImplementationOnce((async (input: never) => {
    reached();
    await held;
    return link(input);
  }) as never);

  const first = saveToShelf();
  await writing;
  return { first, other, release, restore: () => spy.mockRestore() };
}

it('a save into a store that takes none is refused at once, and not after the save ahead of it', async () => {
  const { first, other, release, restore } = await saveHeldInTheLock();
  let firstIsDone = false;
  void first.then(() => { firstIsDone = true; });
  await put(shelf, OFF);
  // Whatever the second does while the first is held; nothing else lets it end.
  const second = saveToShelf(other).then(() => 'saved', (error: Error) => error.message);
  let timer: NodeJS.Timeout | undefined;
  const early = await Promise.race([second, new Promise((resolve) => { timer = setTimeout(resolve, 2_000, 'still waiting'); })]);
  clearTimeout(timer);
  expect(firstIsDone).toBe(false);
  release();
  await Promise.all([first, second]);
  restore();
  expect(early).toEqual(SAID.off);
});

it('a save that waited for another asks again: the store may have changed meanwhile', async () => {
  const { first, other, release, restore } = await saveHeldInTheLock();
  // The second finds the store open and takes its place behind the first.
  const queue = processSingleton('keyed-lock.photos.album-picture.saves', () => new Map<string, unknown>());
  const ahead = queue.get(shelf);
  expect(ahead).toBeDefined();
  const second = saveToShelf(other);
  second.catch(() => {});
  for (let i = 0; i < 400 && queue.get(shelf) === ahead; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(queue.get(shelf)).not.toBe(ahead);
  await put(shelf, WRITING_BACK);
  release();

  const saved = await first;
  await expect(second).rejects.toMatchObject({ code: 'CONFLICT', message: SAID.writingBack });
  restore();
  expect((await albumOf(shelf)).map((entry) => entry.id)).toEqual([saved.linkId]);
});

describe("the albums a chat's Save Image dialog offers", () => {
  const seat = (id: string, controlledBy: 'user' | 'llm', displayOrder: number) => ({
    id: crypto.randomUUID(), type: 'CHARACTER', characterId: id, controlledBy, displayOrder, isActive: true, status: 'active',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  /** The ids the dialog offers, those of frozen stores that it leaves out, and the one it opens on. */
  const offered = async (chatId: string) => {
    const answer = await handleGetPhotoAlbums(chatId, { repos: getRepositories(), user: { id: SINGLE_USER_ID } } as never);
    expect(answer.status).toBe(200);
    const { albums } = await answer.json() as unknown as { albums: PhotoAlbumOption[] };
    return { ids: albums.filter(takesPictures).map((album) => album.mountPointId), frozen: albums.filter((album) => album.frozen).map((album) => album.mountPointId), chosen: albums.filter((album) => album.isDefault).map((album) => album.mountPointId) };
  };
  let chatId: string;
  let castVault: string;
  let library: string;
  let linked: string;
  let general: string;
  beforeEach(async () => {
    const repos = getRepositories();
    const cast = await repos.characters.create({ name: `Bertram ${counter}` } as never);
    castVault = (await getCharacterVaultStore(cast.id))!.mountPointId;
    const project = await repos.projects.create({ name: `Loom ${counter}` } as never);
    library = (await ensureOwnerOfficialStore('project', project.id, project.name))!.mountPointId;
    linked = await makeStore('Tide Tables');
    await repos.projectDocMountLinks.link(project.id, linked);
    general = (await getGeneralMountPointId())!;
    chatId = (await repos.chats.create({
      userId: SINGLE_USER_ID, title: `Quay ${counter}`, projectId: project.id, contextSummary: null, tags: [],
      participants: [seat(characterId, 'user', 0), seat(cast.id, 'llm', 1)],
    } as never)).id;
  });
  afterEach(() => put(general, { enabled: true }));

  it('are all of them, and the one of the character you play is chosen', async () => {
    const { ids, chosen } = await offered(chatId);
    expect([...ids].sort()).toEqual([vault, castVault, library, linked, general].sort());
    expect(chosen).toEqual([vault]);
  });

  it('mark a store that is frozen, which would refuse the save, and one that takes it is chosen', async () => {
    await put(vault, OFF);
    expect(await offered(chatId)).toMatchObject({ ids: expect.not.arrayContaining([vault]), frozen: [vault], chosen: [general] });
    for (const store of [library, linked, general]) await put(store, OFF);
    expect(await offered(chatId)).toMatchObject({ ids: [castVault], chosen: [castVault] });
    expect((await listAllPhotoAlbumOptions(getRepositories())).find((album) => album.mountPointId === vault)).toMatchObject({ frozen: true });
  });

  it('keep a store that is being converted, as the list of every album does: the save says why it has to wait', async () => {
    await put(vault, WRITING_BACK);
    expect(await offered(chatId)).toMatchObject({ ids: expect.arrayContaining([vault]), chosen: [vault] });
    expect((await listAllPhotoAlbumOptions(getRepositories())).map((album) => album.mountPointId)).toContain(vault);
  });
});

describe('L171: whoever asked for the save is told which store refused it, and why', () => {
  const answered = async (asked: Response | Promise<Response>) => {
    const answer = await asked;
    return { status: answer.status, body: await answer.json() };
  };
  const post = (query = '', body: object = {}) => new Request(`http://localhost:3000/api/v1/x${query}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const refusal = { status: 409, body: { code: 'CONFLICT', error: SAID.writingBack } };

  it('on the photo page of a character, for a stored picture and for an avatar roll', async () => {
    const roll = await writeCharacterAvatarToVault({
      characterId, kind: 'history', filename: 'roll.png', content: await png(), contentType: 'image/png',
      ...linkMetaForGenerated({
        userId: SINGLE_USER_ID, linkedTo: [characterId], tags: [characterId], generationKey: `key-${counter}`, generation: { prompt: 'A portrait', model: 'm' },
      } as never),
    });
    await put(vault, WRITING_BACK);
    const before = stored();
    expect(await answered(CHARACTER_PHOTOS(post('', { linkId: picture }), { params: Promise.resolve({ id: characterId }) } as never))).toMatchObject(refusal);
    for (const action of ['save-to-album', 'set-avatar']) {
      expect(await answered(AVATAR_ROLL(post(`?action=${action}`), { params: Promise.resolve({ id: characterId, fileId: roll.linkId }) } as never))).toMatchObject(refusal);
    }
    expect(stored()).toEqual(before);
  });

  it('on My Photos', async () => {
    await put(uploads, WRITING_BACK);
    expect(await answered(MY_PHOTOS(post('', { linkId: picture })))).toMatchObject(refusal);
  });

  it.each([
    ['frozen', OFF],
    ['being written back to a folder', WRITING_BACK],
  ])('but not in a chat, where a character whose vault is %s is told only that it cannot be done now', async (_state, state) => {
    await put(vault, state);
    const before = stored();
    const kept = await executeDocEditTool('keep_image' as never, { uuid: picture } as never, { userId: SINGLE_USER_ID, characterId } as never);
    expect(kept).toMatchObject({ success: false, error: expect.stringMatching(/^The place where this is kept cannot be changed right now/) });
    expect(stored()).toEqual(before);
  });
});
