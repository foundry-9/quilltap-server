/**
 * What the daily clean-up takes from a chat that has gone quiet (refactor 5.1,
 * S11.P11, D20), on a real instance with the real writers: a portrait has the
 * link in its character's vault, the meta and the timeline row that the avatar
 * job gives it.
 */

jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/lantern-store-bridge');
// Started and not waited for by a write, and they would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
// A deconversion starts the store's watcher and does not wait for it.
jest.mock('@/lib/mount-index/watcher', () => ({
  ...jest.requireActual('@/lib/mount-index/watcher'),
  refreshMountPoint: jest.fn(async () => undefined),
}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import { randomBytes, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { collapseStaleChatAssets } from '@/lib/background-jobs/maintenance/collapse-stale-chat-assets';
import { loadAvatarTimeline } from '@/lib/chat/salon-avatar-loader';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge';
import { linkMetaForGenerated } from '@/lib/files/generated-file-row';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { deriveAvatarCacheKey } from '@/lib/image-gen/avatar-cache';
import { replaceStoredFile } from '@/lib/files/replace-stored-file';
import { moveFile } from '@/lib/mount-index/file-ops';
import { findRollsForCharacter, saveAvatarRollToAlbum } from '@/lib/photos/avatar-rolls-service';
import { getRepositories } from '@/lib/repositories/factory';

jest.setTimeout(120_000);

const repos = () => getRepositories();
const SPOKEN = '2026-06-01T10:00:00.000Z';
const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const COAT = deriveAvatarCacheKey('Hesper, in a green coat');

let instance: RealInstance;
let hesper: string;
let chat: string;
let minute = 0;

const png = () => sharp(randomBytes(16 * 16 * 3), { raw: { width: 16, height: 16, channels: 3 } }).png().toBuffer();
const makeChat = async (spokenAt = SPOKEN) => {
  const { id } = await repos().chats.create({ userId: SINGLE_USER_ID, title: 'Under Glass', participants: [], tags: [] } as never);
  await say(id, [], spokenAt);
  return id;
};
const say = (chatId: string, attachments: string[], createdAt = SPOKEN) =>
  repos().chats.addMessage(chatId, { id: randomUUID(), type: 'message', role: 'USER', content: 'See here.', attachments, createdAt } as never);

/** A portrait as the avatar job files one. Each is a minute newer than the one before. */
const paint = async (chatId: string, generationKey: string | null = COAT) => {
  const { linkId } = await writeCharacterAvatarToVault({
    characterId: hesper, kind: 'history', filename: 'avatar_Hesper.png', content: await png(), contentType: 'image/png',
    ...linkMetaForGenerated({ linkedTo: [chatId, hesper], tags: [hesper], generationKey }),
  });
  age(linkId);
  getRawMountIndexDatabase()!.prepare('UPDATE doc_mount_link_meta SET createdAt = ? WHERE linkId = ?')
    .run(new Date(Date.parse(SPOKEN) + ++minute * 60_000).toISOString(), linkId);
  return linkId;
};
/** What the avatar job does with a portrait it painted or found. */
const wear = async (chatId: string, imageId: string) => {
  await repos().avatarTimeline.record({ chatId, characterId: hesper, imageId, source: 'generated', priorImageId: null });
  await repos().chats.setCharacterAvatar(chatId, hesper, { imageId, generatedAt: SPOKEN, afterMessageCount: 1 });
  await repos().characters.setChatAvatarOverride(hesper, chatId, imageId);
};
/** Two days older than it is, as every picture here but a new one is. */
const age = (linkId: string) => {
  const db = getRawMountIndexDatabase()!;
  for (const [table, column] of [['doc_mount_file_links', 'id'], ['doc_mount_link_subjects', 'linkId'], ['doc_mount_link_meta', 'linkId']]) {
    db.prepare(`UPDATE "${table}" SET createdAt = ? WHERE "${column}" = ?`).run(SPOKEN, linkId);
  }
  return linkId;
};
/** A picture as the Lantern's job (`generated`) or the image tool (`tool`) stores one, just now. */
const store = async (subfolder: 'generated' | 'tool') => (await writeLanternBackgroundToMountStore({
  filename: `${subfolder === 'generated' ? 'story_background' : 'generated'}_${Date.now()}.webp`,
  content: await png(), contentType: 'image/png', subfolder, ...linkMetaForGenerated({ linkedTo: [chat] }),
})).linkId;
const lantern = async (subfolder: 'generated' | 'tool') => age(await store(subfolder));
const moveTo = async (linkId: string, destMountPointId: string, destPath: string) => {
  const link = (await repos().docMountFileLinks.findByIdWithContent(linkId))!;
  await moveFile({ sourceMountPointId: link.mountPointId, sourcePath: link.relativePath, destMountPointId, destPath });
  expect(await repos().docMountFileLinks.findByIdWithContent(linkId)).toMatchObject({ mountPointId: destMountPointId, relativePath: destPath });
  return linkId;
};
/** How many statements read the attachments of the messages while `work` runs. */
const messageReads = async (work: () => Promise<unknown>) => {
  const prepare = jest.spyOn(getRawDatabase()!, 'prepare');
  await work();
  const reads = prepare.mock.calls.filter(([sql]) => sql.includes('"chat_messages"') && sql.includes('"attachments"')).length;
  prepare.mockRestore();
  return reads;
};

/** Runs the sweep and answers which of these are gone. */
async function goneOf(pictures: Record<string, string>) {
  const { filesDeleted } = await collapseStaleChatAssets(NOW);
  const gone: string[] = [];
  for (const [name, linkId] of Object.entries(pictures)) {
    if (!(await repos().docMountFileLinks.findByIdWithContent(linkId))) gone.push(name);
  }
  expect(filesDeleted).toBe(gone.length);
  return gone;
}

beforeAll(async () => {
  instance = await startRealInstance('quiet-chat-pictures', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(async () => {
  hesper = (await repos().characters.create({ name: 'Hesper' } as never)).id;
  chat = await makeChat();
});
afterEach(async () => {
  getRawDatabase()!.exec('DELETE FROM characters; DELETE FROM projects;');
  for (const { id } of await repos().chats.findAll()) await repos().chats.delete(id);
});

it('takes a portrait that nothing but its own link in the vault holds, with its meta and its bytes', async () => {
  const unused = await paint(chat);
  const newest = await paint(chat);
  const { fileId } = (await repos().docMountFileLinks.findByIdWithContent(unused))!;

  expect(await goneOf({ unused, newest })).toEqual(['unused']);

  const left = (table: string, column: string, id: string) =>
    getRawMountIndexDatabase()!.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${column}" = ?`).get(id);
  expect([
    left('doc_mount_link_meta', 'linkId', unused), left('doc_mount_link_subjects', 'linkId', unused),
    left('doc_mount_files', 'id', fileId), left('doc_mount_blobs', 'fileId', fileId),
  ]).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }, { n: 0 }]);
  expect((await findRollsForCharacter(hesper, repos())).map((roll) => roll.linkId)).toEqual([newest]);
  expect(await goneOf({ newest })).toEqual([]);
});

it('keeps every face that an old line of any chat is drawn with', async () => {
  const [first, second] = [await paint(chat), await paint(chat)];
  await wear(chat, first);
  await wear(chat, second);
  const another = await makeChat('2026-11-30T10:00:00.000Z');
  const borrowed = await paint(chat);
  await wear(another, borrowed);
  const newest = await paint(another);
  await wear(another, newest);

  expect(await goneOf({ first, second, borrowed, newest })).toEqual([]);
  expect((await loadAvatarTimeline(chat, repos())).filter((segment) => segment.missing)).toEqual([]);
});

it('keeps a portrait in the album, a character\'s own portrait, one with no outfit recorded and the only one of an outfit', async () => {
  const [album, own] = [await paint(chat), await paint(chat)];
  await saveAvatarRollToAlbum({ characterId: hesper, linkId: album, repos: repos() });
  await repos().characters.update(hesper, { defaultImageId: own });
  const [noOutfit, only, newest] = [await paint(chat, null), await paint(chat, deriveAvatarCacheKey('Hesper, in a silk gown')), await paint(chat)];
  expect(await goneOf({ album, own, noOutfit, only, newest })).toEqual([]);
});

it('takes a superseded backdrop that its own chat announced, and keeps one that another chat shows and every image-tool picture', async () => {
  const [announced, quoted, current, sketch] = [await lantern('generated'), await lantern('generated'), await lantern('generated'), await lantern('tool')];
  await repos().chats.update(chat, { storyBackgroundImageId: current });
  await say(chat, [announced, quoted]);
  await say(await makeChat('2026-11-30T10:00:00.000Z'), [quoted]);
  expect(await goneOf({ announced, quoted, current, sketch })).toEqual(['announced']);
});

it.each(['chat_avatar_timeline', 'chat_messages', 'doc_mount_link_subjects', 'doc_mount_link_aliases'])('takes nothing while %s cannot be read', async (table) => {
  const unused = await paint(chat);
  const newest = await paint(chat);
  const backdrop = await lantern('generated');
  const mend = instance.breakTable(table);
  try {
    await collapseStaleChatAssets(NOW).catch(() => undefined);
  } finally {
    mend();
  }
  expect(await goneOf({ unused, newest, backdrop })).toEqual(['unused', 'backdrop']);
});

it('keeps an image-tool picture wherever somebody moves it', async () => {
  const project = await repos().projects.create({ name: 'Herbarium' } as never);
  const projectStore = (await repos().projects.findNamesAndStores()).find(({ id }) => id === project.id)!.storeId!;
  const shelf = (await repos().docMountPoints.create({
    name: 'Shelf', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  const vault = (await repos().characters.findByIdRaw(hesper))!.characterDocumentMountPointId!;
  const pictures: Record<string, string> = {};
  for (const [name, mountPointId] of Object.entries({ shelf, projectStore, vault })) {
    pictures[`${name} backdrops`] = await moveTo(await lantern('tool'), mountPointId, 'story-backgrounds/a.webp');
    pictures[`${name} portraits`] = await moveTo(await lantern('tool'), mountPointId, 'character-avatars/b.webp');
  }
  const tool = await lantern('tool');
  const { mountPointId: lanternStore } = (await repos().docMountFileLinks.findByIdWithContent(tool))!;
  pictures['the Lantern\'s backdrops'] = await moveTo(tool, lanternStore, 'generated/c.webp');
  pictures['the vault\'s portraits'] = await moveTo(await lantern('tool'), vault, 'images/history/d.webp');
  // A backdrop that a person put on a shelf of their own is theirs; in the project's store it is where the job puts one.
  pictures['a backdrop on the shelf'] = await moveTo(await lantern('generated'), shelf, 'story-backgrounds/e.webp');
  const ofProject = await moveTo(await lantern('generated'), projectStore, 'story-backgrounds/f.webp');
  expect(await goneOf({ ...pictures, ofProject })).toEqual(['ofProject']);
});

it('leaves a picture alone that was stored and is not bound to its chat yet', async () => {
  const fresh = await store('generated');
  const { createdAt } = (await repos().docMountFileLinks.findByIdWithContent(fresh))!;
  const soon = Date.parse(String(createdAt)) + 60_000;
  expect((await collapseStaleChatAssets(soon)).filesDeleted).toBe(0);
  expect((await collapseStaleChatAssets(soon + 2 * 24 * 60 * 60_000)).filesDeleted).toBe(1);
});

it('reads no message when the timeline keeps the portraits of every quiet chat, and the messages once when something may go', async () => {
  for (let n = 0; n < 5; n++) {
    const quiet = await makeChat();
    await wear(quiet, await paint(quiet));
    await wear(quiet, await paint(quiet));
  }
  expect(await messageReads(() => collapseStaleChatAssets(NOW))).toBe(0);
  const unused = await paint(chat);
  const newest = await paint(chat);
  // The pass, and for the one that goes a look at what was stored since.
  expect(await messageReads(() => goneOf({ unused, newest }))).toBe(1);
});

it('counts the quiet chats it could not do while a character\'s list of avatars is damaged, and goes on when it is mended', async () => {
  const backdrop = await lantern('generated');
  const damage = getRawDatabase()!.prepare('UPDATE characters SET avatarOverrides = ? WHERE id = ?');
  damage.run('[{"chatId":', hesper);
  expect(await collapseStaleChatAssets(NOW)).toMatchObject({ staleChats: 1, chatsNotDone: 1, filesDeleted: 0, notDoneBecause: [expect.stringContaining('avatar')] });
  damage.run('[]', hesper);
  expect(await goneOf({ backdrop })).toEqual(['backdrop']);
});

it('counts a picture whose store is switched off', async () => {
  const backdrop = await lantern('generated');
  const { mountPointId } = (await repos().docMountFileLinks.findByIdWithContent(backdrop))!;
  await repos().docMountPoints.update(mountPointId, { enabled: false });
  try {
    expect(await collapseStaleChatAssets(NOW)).toMatchObject({ filesDeleted: 0, picturesRefused: 1, chatsNotDone: 0 });
  } finally {
    await repos().docMountPoints.update(mountPointId, { enabled: true });
  }
  expect(await goneOf({ backdrop })).toEqual(['backdrop']);
});

describe('what happens between the pass over the messages and a delete', () => {
  /** Runs the sweep and does `act` once, when the pass has ended and nothing has gone yet. */
  const sweepAnd = async (act: () => Promise<unknown>) => {
    const { chats } = repos();
    const read = chats.findAttachmentUsesInSlices.bind(chats);
    const spy = jest.spyOn(chats, 'findAttachmentUsesInSlices').mockImplementationOnce(async (ids, after) => {
      const pass = await read(ids, after);
      // The sweep would take a throw for a read that failed.
      await act().catch((error: unknown) => { failed = error; });
      return pass;
    });
    let failed: unknown;
    try {
      const { filesDeleted, notDoneBecause } = await collapseStaleChatAssets(NOW);
      if (failed) throw failed;
      expect(spy).toHaveBeenCalled();
      expect(notDoneBecause).toEqual([]);
      return filesDeleted;
    } finally {
      spy.mockRestore();
    }
  };
  const lastRow = () => getRawDatabase()!.prepare('SELECT rowid AS at, id FROM chat_messages ORDER BY rowid DESC LIMIT 1').get() as { at: number; id: string };

  it('sees a message that was given the number of a deleted one', async () => {
    const backdrop = await lantern('generated');
    const another = await makeChat('2026-11-30T10:00:00.000Z');
    const newest = lastRow();
    expect(await sweepAnd(async () => {
      await repos().chats.deleteMessagesByIds(another, [newest.id]);
      await say(another, [backdrop]);
      expect(lastRow()).toMatchObject({ at: newest.at });
    })).toBe(0);
  });

  // SQLite reserves the right to do this in a VACUUM; the one in use keeps the numbers, so it is done by hand.
  it('sees a message that was stored after the messages were numbered afresh', async () => {
    const backdrop = await lantern('generated');
    const another = await makeChat('2026-11-30T10:00:00.000Z');
    await say(another, []);
    await say(another, []);
    const newest = lastRow();
    getRawDatabase()!.prepare('DELETE FROM chat_messages WHERE rowid = ?').run(newest.at - 1);
    expect(await sweepAnd(async () => {
      getRawDatabase()!.prepare('UPDATE chat_messages SET rowid = rowid - 1 WHERE rowid = ?').run(newest.at);
      await say(another, [backdrop]);
      expect(lastRow().at).toBeLessThanOrEqual(newest.at);
    })).toBe(0);
  });

  it('keeps an upload that replaced the picture, in the same place and under the same link', async () => {
    const backdrop = await lantern('generated');
    const content = await png();
    expect(await sweepAnd(() => replaceStoredFile(backdrop, {
      content, contentType: 'image/png', filename: 'fern.png', category: 'IMAGE', addTags: [], addSubjects: [],
    }))).toBe(0);
    expect(await repos().docMountFileLinks.findByIdWithContent(backdrop)).not.toBeNull();
  });

  it('keeps a file that a person put in the picture\'s place in a store that is a folder on disk', async () => {
    const store = (await repos().docMountPoints.create({
      name: 'Shelf on disk', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
      lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never)).id;
    const place = 'restored/story-backgrounds/story_background_1.webp';
    const pair = { replaced: await moveTo(await lantern('generated'), store, place), other: await moveTo(await lantern('generated'), store, place.replace('1', '2')) };
    const folder = await fs.realpath(await fs.mkdtemp(path.join(instance.baseDir, 'shelf-')));
    await deconvertStoreToFilesystem(store, folder);
    expect((await repos().docMountFileLinks.findByIdWithContent(pair.replaced))?.source).toBe('filesystem');

    const mine = await png();
    expect(await sweepAnd(() => fs.writeFile(path.join(folder, place), mine))).toBe(1);
    expect((await fs.readFile(path.join(folder, place))).equals(mine)).toBe(true);
    await expect(fs.access(path.join(folder, place.replace('1', '2')))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
