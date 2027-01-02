/**
 * Removals wait for a frozen store (refactor 5.1, S9.P33, #1512, #1527): the id of
 * a deleted tag or project, and the copy of a deleted chat's summary, stay on the
 * files of a store that is frozen, are owed, and are taken off when it is unfrozen.
 * What has come back meanwhile is not taken off. Until then no reader shows the id
 * of a thing that is gone.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/conversation-summary-vault-bridge');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { writeConversationSummaryToVaults } from '@/lib/file-storage/conversation-summary-vault-bridge';
import { settleOwedRemovals } from '@/lib/file-storage/settle-removals';
import { getInstanceSettings } from '@/lib/instance-settings';
import { deleteInstanceSettingSync, readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { deleteInstancePreferences, restoreInstanceSettingRows } from '@/lib/instance-settings/restore-rows';
import { linkFile } from '@/lib/mount-index/file-ops';
import { getChatGallery } from '@/lib/photos/chat-gallery';
import { lookupPictures } from '@/lib/research/pictures';
import { deleteStore, updateStore } from '@/lib/mount-index/store-admin';
import { getRepositories } from '@/lib/repositories/factory';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import * as image from '@/server/routes/v1/images/[id]/route';
import * as images from '@/server/routes/v1/images/route';
import * as project from '@/server/routes/v1/projects/[id]/route';
import * as tag from '@/server/routes/v1/tags/[id]/route';

const KEY = 'summary_removals_owed_v1';
let instance: RealInstance;
let shelf: string, annex: string, onShelf: string, onAnnex: string, tagId: string, projectId: string;
let counter = 0;
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

type Handler = (request: Request, context?: unknown) => Promise<Response>;
const call = async (handler: unknown, method: string, path: string, id?: string) => {
  const res = await (handler as Handler)(new Request(`http://localhost:3000/api/v1/${path}`, { method }), id ? { params: Promise.resolve({ id }) } : undefined);
  return { status: res.status, body: await res.json() as Record<string, any> };
};
const deleteTag = () => call(tag.DELETE, 'DELETE', `tags/${tagId}`, tagId);
const deleteProject = () => call(project.DELETE, 'DELETE', `projects/${projectId}`, projectId);

const makeStore = async (name: string, over: object = {}) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...over,
} as never)).id;
const setEnabled = (store: string, enabled: boolean) => repos().docMountPoints.update(store, { enabled } as never);

const picture = async (store: string, tags: string[], subjects: string[], name = 'lamp.png') => {
  const data = Buffer.from(`a picture ${counter} ${store} ${name}`);
  return (await repos().docMountFileLinks.linkBlobContent({
    mountPointId: store, relativePath: name, fileName: name, folderId: null, originalFileName: name, normalizeImages: false,
    originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: sha256OfBuffer(data), description: '', data,
    linkMeta: { meta: { category: 'IMAGE', source: 'UPLOADED', tags }, subjects },
  } as never)).link.id;
};

/** What is filed beside the files of a store. */
const filedIn = (store: string) => {
  const all = (table: string, order: string) => index().prepare(
    `SELECT * FROM ${table} WHERE linkId IN (SELECT id FROM doc_mount_file_links WHERE mountPointId = ?) ORDER BY ${order}`).all(store);
  return JSON.stringify([all('doc_mount_link_meta', 'linkId'), all('doc_mount_link_subjects', 'linkId, subjectId')]);
};
const names = (store: string, id: string) => filedIn(store).includes(id);
const owed = () => JSON.parse(readInstanceSettingTextSync(KEY) ?? '[]') as unknown[];
/** What runs behind an answer has been done. */
const settled = async (done: () => unknown) => {
  for (let tries = 0; ; tries++) {
    try { return await done(); } catch (error) { if (tries > 80) throw error; await new Promise((resolve) => setTimeout(resolve, 25)); }
  }
};

beforeAll(async () => {
  instance = await startRealInstance('frozen-store-removals-owed', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await getInstanceSettings();
}, 240_000);

afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  counter += 1;
  deleteInstanceSettingSync(KEY);
  shelf = await makeStore(`Shelf ${counter}`);
  annex = await makeStore(`Annex ${counter}`);
  tagId = (await repos().tags.create({ userId: SINGLE_USER_ID, name: `Harbour ${counter}`, nameLower: `harbour ${counter}` } as never)).id;
  projectId = (await repos().projects.create({ name: `Survey ${counter}` } as never)).id;
  onShelf = await picture(shelf, [tagId], [projectId]);
  onAnnex = await picture(annex, [tagId], [projectId]);
});

const KINDS = [
  { kind: 'tag', id: () => tagId, remove: deleteTag, again: () => repos().tags.create({ userId: SINGLE_USER_ID, name: `Harbour ${counter}`, nameLower: `harbour ${counter}` } as never, { id: tagId } as never) },
  { kind: 'project', id: () => projectId, remove: deleteProject, again: () => repos().projects.create({ name: `Survey ${counter}` } as never, { id: projectId } as never) },
] as const;

describe.each(KINDS)('the id of a deleted $kind', ({ kind, id, remove, again }) => {
  it('stays on the files of a frozen store, is owed, and goes when the store is unfrozen', async () => {
    await setEnabled(shelf, false);
    const before = filedIn(shelf);
    expect(await remove()).toMatchObject({ status: 200 });
    expect(filedIn(shelf)).toBe(before);
    expect(names(annex, id())).toBe(false);
    expect(owed()).toEqual([{ kind, id: id(), mountPointId: shelf }]);
    await updateStore(shelf, { enabled: true } as never);
    await settled(() => expect(names(shelf, id())).toBe(false));
    await settled(() => expect(owed()).toEqual([]));
  });

  it('stays while the store is frozen still, and goes at a start', async () => {
    await setEnabled(shelf, false);
    const before = filedIn(shelf);
    await remove();
    await settleOwedRemovals();
    expect([filedIn(shelf), owed().length]).toEqual([before, 1]);
    await setEnabled(shelf, true);
    await Promise.all([settleOwedRemovals(), settleOwedRemovals()]);
    expect([names(shelf, id()), owed()]).toEqual([false, []]);
  });

  it('is left alone when the same one is there again: the debt is dropped', async () => {
    await setEnabled(shelf, false);
    await remove();
    await again();
    await setEnabled(shelf, true);
    await settleOwedRemovals();
    expect([names(shelf, id()), owed()]).toEqual([true, []]);
  });

  it('is named in the answer by the stores that carry it still, and by none when all took the change', async () => {
    await setEnabled(shelf, false);
    expect((await remove()).body).toMatchObject({ success: true, owedBy: [{ id: shelf, name: `Shelf ${counter}`, reason: 'frozen' }] });
  });

  it('is named with why, when the store is being converted or its files cannot be changed', async () => {
    await repos().docMountPoints.update(shelf, { conversionStatus: 'converting' } as never);
    const table = kind === 'tag' ? 'UPDATE ON doc_mount_link_meta WHEN OLD.linkId' : 'DELETE ON doc_mount_link_subjects WHEN OLD.linkId';
    index().exec(`CREATE TEMP TRIGGER held BEFORE ${table} = '${onAnnex}' BEGIN SELECT RAISE(ABORT, 'held'); END`);
    let answer;
    try { answer = await remove(); } finally {
      index().exec('DROP TRIGGER held');
      await repos().docMountPoints.update(shelf, { conversionStatus: 'idle' } as never);
    }
    expect((answer.body.owedBy as Array<{ id: string; reason: string }>).map(({ id: store, reason }) => [store, reason]).sort()).toEqual([[shelf, 'converting'], [annex, 'unwritable']].sort());
    // Neither will thaw: the next start does it.
    await settleOwedRemovals();
    expect([names(shelf, id()), names(annex, id()), owed()]).toEqual([false, false, []]);
  });

  it('is taken off everywhere, and no store is named, when none is frozen', async () => {
    expect((await remove()).body).toMatchObject({ success: true, owedBy: [] });
    expect([names(shelf, id()), names(annex, id())]).toEqual([false, false]);
  });

  it.each(['still frozen', 'unfrozen'] as const)('is owed or taken off when the store is unfrozen and settled just before the delete, the store being %s after it', async (store) => {
    await setEnabled(shelf, false);
    const links = repos().docMountFileLinks;
    const real = links.findStoresFiledUnder.bind(links);
    // The stores have been read, and the thing is there still: nothing is owed yet.
    const held = jest.spyOn(Object.getPrototypeOf(links), 'findStoresFiledUnder').mockImplementationOnce(async (...args: unknown[]) => {
      const stores = await real(...args as Parameters<typeof real>);
      await setEnabled(shelf, true);
      await settleOwedRemovals();
      expect([owed(), names(shelf, id())]).toEqual([[], true]);
      await setEnabled(shelf, store === 'unfrozen');
      return stores;
    });
    try { expect((await remove()).status).toBe(200); } finally { held.mockRestore(); }
    expect(names(shelf, id())).toBe(store === 'still frozen');
    await setEnabled(shelf, true);
    await settleOwedRemovals();
    expect([names(shelf, id()), owed()]).toEqual([false, []]);
  });

  it('is owed by every store that carries it before it is taken off the first', async () => {
    const links = repos().docMountFileLinks;
    const real = links.removeFiledUnder.bind(links);
    let before: unknown[] = [];
    const held = jest.spyOn(Object.getPrototypeOf(links), 'removeFiledUnder').mockImplementationOnce(async (...args: unknown[]) => {
      before = owed();
      return real(...args as Parameters<typeof real>);
    });
    try { expect((await remove()).status).toBe(200); } finally { held.mockRestore(); }
    expect(before).toHaveLength(2);
    expect(before).toEqual(expect.arrayContaining([shelf, annex].map((mountPointId) => ({ kind, id: id(), mountPointId }))));
    expect(owed()).toEqual([]);
  });

  it('stays on every file, and is owed by none, when the delete fails', async () => {
    await setEnabled(shelf, false);
    const before = [filedIn(shelf), filedIn(annex)];
    const main = getRawDatabase()!;
    main.exec(`CREATE TEMP TRIGGER refused BEFORE DELETE ON main."${kind}s" BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    try { expect((await remove()).status).toBe(500); } finally { main.exec('DROP TRIGGER refused'); }
    expect([filedIn(shelf), filedIn(annex)]).toEqual(before);
    expect(owed()).toEqual([]);
  });

  it('is owed no more when the store has been deleted', async () => {
    await setEnabled(shelf, false);
    await remove();
    await deleteStore(shelf);
    await settleOwedRemovals();
    expect(owed()).toEqual([]);
  });

  it('is taken off a copy that was made of the file in the meantime, too', async () => {
    await setEnabled(shelf, false);
    await remove();
    await linkFile({ sourceMountPointId: shelf, sourcePath: 'lamp.png', destMountPointId: annex, destPath: 'copy.png' }).catch(() => undefined);
    const [copy] = index().prepare('SELECT id FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = ?').all(annex, 'copy.png') as Array<{ id: string }>;
    if (copy) await repos().docMountLinkMeta.addTag(copy.id, id());
    await setEnabled(shelf, true);
    await settleOwedRemovals();
    expect([names(shelf, id()), names(annex, id())]).toEqual([false, false]);
  });

  it('that cannot be taken off does not keep another debt', async () => {
    const other = await makeStore(`Loft ${counter}`);
    await picture(other, [tagId], [projectId]);
    await setEnabled(shelf, false);
    await setEnabled(other, false);
    await remove();
    expect(owed()).toHaveLength(2);
    // Damaged entries, and one of a store whose files cannot be changed now.
    writeInstanceSettingTextSync(KEY, JSON.stringify([7, { kind: 'moon', id: id(), mountPointId: shelf }, ...owed()]));
    await setEnabled(shelf, true);
    await setEnabled(other, true);
    const table = kind === 'tag' ? 'UPDATE ON doc_mount_link_meta WHEN OLD.linkId' : 'DELETE ON doc_mount_link_subjects WHEN OLD.linkId';
    index().exec(`CREATE TEMP TRIGGER held BEFORE ${table} = '${onShelf}' BEGIN SELECT RAISE(ABORT, 'held'); END`);
    try { await settleOwedRemovals(); } finally { index().exec('DROP TRIGGER held'); }
    expect([names(shelf, id()), names(other, id())]).toEqual([true, false]);
    expect(owed()).toEqual([{ kind, id: id(), mountPointId: shelf }]);
    await settleOwedRemovals();
    expect([names(shelf, id()), owed()]).toEqual([false, []]);
  });

  it('stays on a folder store that no scan has finished, and goes when that one is unfrozen, with no wait for the scan', async () => {
    const unseen = await makeStore(`Attic ${counter}`, { mountType: 'filesystem', basePath: `/nowhere/attic-${counter}`, enabled: false });
    await picture(unseen, [tagId], [projectId]);
    await remove();
    expect(names(unseen, id())).toBe(true);
    await updateStore(unseen, { enabled: true } as never);
    await settled(() => expect(names(unseen, id())).toBe(false));
  });
});

it('a list of an earlier version is read: an entry without a kind is a summary', async () => {
  const gone = randomUUID();
  writeInstanceSettingTextSync(KEY, JSON.stringify([[gone, shelf, null], [randomUUID(), randomUUID(), randomUUID()]]));
  await setEnabled(shelf, false);
  await deleteTag();
  expect(owed()).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'summary', id: gone, mountPointId: shelf, linkId: null }), { kind: 'tag', id: tagId, mountPointId: shelf }]));
  await setEnabled(shelf, true);
  await settleOwedRemovals();
  expect(owed()).toEqual([]);
});

it('a restore that replaces clears the list and takes the one of the backup', async () => {
  await setEnabled(shelf, false);
  await deleteTag();
  const theirs = [{ kind: 'project', id: randomUUID(), mountPointId: annex }];
  deleteInstancePreferences(getRawDatabase()!);
  expect(owed()).toEqual([]);
  await restoreInstanceSettingRows([{ key: KEY, value: JSON.stringify(theirs) }], { mode: 'replace' });
  expect(owed()).toEqual(theirs);
});

describe('the copy of a deleted chat\'s summary (#1527)', () => {
  const world = async () => {
    const at = '2026-01-01T00:00:00.000Z';
    const characterId = (await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never)).id;
    const vault = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
    const chat = {
      userId: SINGLE_USER_ID, title: 'The harbour', tags: [],
      participants: [{ id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: at, updatedAt: at }],
    };
    const chatId = (await repos().chats.create(chat as never)).id;
    await writeConversationSummaryToVaults({
      chatId, chatTitle: 'The harbour', participantCharacterIds: [characterId], summary: 'They spoke of tides.', messageCount: 4, updatedAt: at, createdAt: at,
    } as never);
    const copies = () => (index().prepare(`SELECT relativePath FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath LIKE 'Conversation Summaries/%'`).all(vault)).length;
    return { vault, chat, chatId, copies };
  };

  it('stays when the chat is there again under its id, and the debt is dropped', async () => {
    const w = await world();
    await setEnabled(w.vault, false);
    await repos().chats.delete(w.chatId);
    expect(owed()).toHaveLength(1);
    await repos().chats.create(w.chat as never, { id: w.chatId } as never);
    await setEnabled(w.vault, true);
    await settleOwedRemovals();
    expect([w.copies(), owed()]).toEqual([1, []]);
  });
});

describe('until the store is unfrozen, the id of a thing that is gone is not shown', () => {
  beforeEach(async () => {
    await setEnabled(shelf, false);
    await deleteTag();
    await deleteProject();
    expect([names(shelf, tagId), names(shelf, projectId)]).toEqual([true, true]);
  });

  it('by the pages of a picture', async () => {
    expect((await call(image.GET, 'GET', `images/${onShelf}`, onShelf)).body.data.tags).toEqual([]);
    const listed = (await call(images.GET, 'GET', 'images')).body.data as Array<{ id: string; tags: unknown[] }>;
    expect(listed.find(({ id }) => id === onShelf)!.tags).toEqual([]);
    expect((await call(images.GET, 'GET', `images?tagId=${tagId}`)).body.data).toEqual([]);
  });

  it('by an export of the store or of its files', async () => {
    for (const selection of [
      { type: 'document-stores', scope: 'selected', selectedIds: [shelf], includeMemories: false },
      { type: 'files', scope: 'selected', selectedIds: [onShelf], includeMemories: false },
    ]) {
      const records: string[] = [];
      for await (const record of streamExportRecords(selection as never)) records.push(JSON.stringify(record));
      const text = records.join('\n');
      expect(text).toContain('lamp.png');
      expect([text.includes(tagId), text.includes(projectId)]).toEqual([false, false]);
    }
  });

  it('but a tag that is there again is shown at once', async () => {
    await KINDS[0].again();
    expect((await call(image.GET, 'GET', `images/${onShelf}`, onShelf)).body.data.tags).toEqual([{ tagId, tagType: 'THEME' }]);
    expect(onAnnex).toBeTruthy();
  });
});

describe('a file whose tags are damaged', () => {
  const damage = (link: string, text: string) => index().prepare('UPDATE doc_mount_link_meta SET tags = ? WHERE linkId = ?').run(text, link);
  const tagsOf = (link: string) => (index().prepare('SELECT tags FROM doc_mount_link_meta WHERE linkId = ?').get(link) as { tags: string }).tags;

  it.each(['', '["half'])('(%j) is passed over, and a tag is deleted and taken off the others', async (text) => {
    const beside = await picture(shelf, [tagId], [], 'beside.png');
    damage(onShelf, text);
    // The page of the tag counts the files that can be read.
    expect((await call(tag.GET, 'GET', `tags/${tagId}`, tagId)).body.tag._count.fileTags).toBe(2);
    expect((await repos().docMountLinkMeta.findTagUsageCounts()).get(tagId)).toBe(2);
    expect(await deleteTag()).toMatchObject({ status: 200 });
    expect([tagsOf(beside), tagsOf(onAnnex), tagsOf(onShelf)]).toEqual(['[]', '[]', text]);
  });

  it.each(['{"a":"TAG"}', '"TAG"'])('(%s) is JSON and no list: every reader takes it for empty, and it stays as it is', async (shape) => {
    const text = shape.replace('TAG', tagId);
    damage(onShelf, text);
    expect((await repos().docMountLinkMeta.findByTag(tagId)).map(({ linkId }) => linkId)).toEqual([onAnnex]);
    expect((await repos().docMountLinkMeta.findTagUsageCounts()).get(tagId)).toBe(1);
    expect(await repos().docMountFileLinks.findStoresFiledUnder('tag', tagId)).toEqual([annex]);
    expect(await deleteTag()).toMatchObject({ status: 200, body: { owedBy: [] } });
    expect(tagsOf(onShelf)).toBe(text);
  });

  it('does not stall a debt', async () => {
    const beside = await picture(shelf, [tagId], [], 'beside.png');
    await setEnabled(shelf, false);
    await deleteTag();
    damage(onShelf, '');
    await setEnabled(shelf, true);
    await settleOwedRemovals();
    expect([tagsOf(beside), owed()]).toEqual(['[]', []]);
  });
});

it('the pictures of a chat, and the research console, show no id of a thing that is gone', async () => {
  const at = '2026-01-01T00:00:00.000Z';
  const characterId = (await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never)).id;
  const chatId = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The harbour', tags: [],
    participants: [{ id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: at, updatedAt: at }],
  } as never)).id;
  // A repaint that the chat has moved on from: whose it is, its tags and subjects say.
  const tagged = await picture(shelf, [tagId, characterId], [chatId], 'images/history/tagged.png');
  const filed = await picture(shelf, [], [projectId, chatId, characterId], 'images/history/filed.png');
  index().prepare("UPDATE doc_mount_link_meta SET source = 'GENERATED' WHERE linkId IN (?, ?)").run(tagged, filed);
  await setEnabled(shelf, false);
  await deleteTag();
  await deleteProject();
  const { entries } = await getChatGallery(chatId, repos()) as unknown as { entries: Array<{ id: string; characterId?: string }> };
  const of = (id: string) => entries.find((entry) => entry.id === id);
  expect([of(tagged), of(filed)].map((entry) => entry?.characterId)).toEqual([characterId, characterId]);
  const told = await lookupPictures({ picture: filed } as never, { userId: SINGLE_USER_ID }) as { text: string };
  expect(told.text).toContain(`Ottoline Marsh ${counter} (character)`);
  expect(told.text).not.toContain(projectId);
});
