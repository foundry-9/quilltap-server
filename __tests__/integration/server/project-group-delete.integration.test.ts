/**
 * A project or a group is deleted whole (refactor 5.1, S11.P3). What the main
 * database holds of it (the chats' pointer, its history with the cursors and the
 * filings, the row) goes in one transaction or stays. Its store links, its
 * memberships and its id on files follow. Nothing of its store is read, so a
 * store that cannot be read does not keep it.
 *
 * Refusals are made with a trigger and unreadable tables are damaged on disk, so
 * that each fails as SQLite fails it. Every delete goes through the route.
 */

jest.unmock('@/lib/auth/session');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  ...jest.requireActual('@/lib/realtime/bus'),
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));

import '../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { withAsyncTransaction } from '@/lib/database/async-transaction';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { outsideConnectionTurn } from '@/lib/database/connection-turn';
import { settleOwedRemovals } from '@/lib/file-storage/settle-removals';
import { startHistory } from '@/lib/history/manage';
import { readInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import * as group from '@/server/routes/v1/groups/[id]/route';
import * as project from '@/server/routes/v1/projects/[id]/route';

jest.setTimeout(60_000);

type Kind = 'project' | 'group';

let instance: RealInstance;
let counter = 0;
const repos = () => getRepositories();
const main = () => getRawDatabase()!;
const index = () => getRawMountIndexDatabase()!;
const AT = '2026-05-04T10:00:00.000Z';

const TABLE = { project: 'projects', group: 'groups' } as const;
const LINKS = { project: 'project_doc_mount_links', group: 'group_doc_mount_links' } as const;

const remove = async (kind: Kind, id: string) => {
  const handler = (kind === 'project' ? project.DELETE : group.DELETE) as (request: Request, context: unknown) => Promise<Response>;
  const res = await handler(
    new Request(`http://localhost:3000/api/v1/${TABLE[kind]}/${id}`, { method: 'DELETE' }), { params: Promise.resolve({ id }) },
  );
  return { status: res.status, body: await res.json() as Record<string, any> };
};

const makeStore = async (name: string) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

const makeOwner = async (kind: Kind, name: string) =>
  kind === 'project' ? repos().projects.create({ name } as never) : repos().groups.create({ name } as never);
const link = (kind: Kind, id: string, store: string) =>
  kind === 'project' ? repos().projectDocMountLinks.link(id, store) : repos().groupDocMountLinks.link(id, store);

/** An owner with a linked store, a history with a cursor and a filing, and a filed picture or a member. A project has the chat, too. */
async function furnished(kind: Kind) {
  counter += 1;
  const owner = await makeOwner(kind, `The ${kind} of lamps ${counter}`);
  const store = await makeStore(`Lamp shelf ${counter}`);
  await link(kind, owner.id, store);
  const history = await startHistory(kind, owner.id, { sweepEnabled: true });
  const chatId = (await repos().chats.create({
    title: `Oil and wick ${counter}`, projectId: kind === 'project' ? owner.id : null, participants: [],
  } as never)).id;
  await repos().historySweepCursors.setCursor(history.id, chatId, randomUUID(), AT);
  await repos().historyFilings.create({
    historyId: history.id, kind: 'entry', origin: 'sweep', status: 'unreviewed', mountPointId: store, path: 'Knowledge/History/a.md',
    leads: ['A lamp was lit'], itemCount: 1, filedAt: AT,
  } as never);
  if (kind === 'project') {
    const data = Buffer.from(`a picture ${counter}`);
    await repos().docMountFileLinks.linkBlobContent({
      mountPointId: store, relativePath: 'lamp.png', fileName: 'lamp.png', folderId: null, originalFileName: 'lamp.png', normalizeImages: false,
      originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: sha256OfBuffer(data), description: '', data,
      linkMeta: { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [] }, subjects: [owner.id] },
    } as never);
  } else {
    await repos().groupCharacterMembers.addMember(owner.id, randomUUID());
  }
  return { id: owner.id, store, ownStore: owner.officialMountPointId!, historyId: history.id, chatId };
}
type Owner = Awaited<ReturnType<typeof furnished>>;

const rows = (db: ReturnType<typeof main>, sql: string, ...params: unknown[]) => db.prepare(sql).all(...params);
/** What the main database holds of an owner, as stored. */
const inMain = (kind: Kind, { id, historyId, chatId }: Owner) => ({
  row: rows(main(), `SELECT * FROM ${TABLE[kind]} WHERE id = ?`, id),
  chats: rows(main(), 'SELECT id, projectId, updatedAt FROM chats WHERE projectId = ? OR id = ?', id, chatId),
  histories: rows(main(), 'SELECT * FROM histories WHERE ownerId = ?', id),
  cursors: rows(main(), 'SELECT * FROM history_sweep_cursors WHERE historyId = ?', historyId),
  filings: rows(main(), 'SELECT * FROM history_filings WHERE historyId = ?', historyId),
});
/** What the mount index holds of it. */
const inIndex = (kind: Kind, { id }: Owner) => ({
  links: rows(index(), `SELECT * FROM ${LINKS[kind]} WHERE ${kind}Id = ?`, id),
  members: rows(index(), 'SELECT * FROM group_character_members WHERE groupId = ?', id),
  subjects: rows(index(), 'SELECT * FROM doc_mount_link_subjects WHERE subjectId = ?', id),
});
const stored = (kind: Kind, owner: Owner) => ({ ...inMain(kind, owner), ...inIndex(kind, owner) });
const owed = () => JSON.parse(readInstanceSettingTextSync('summary_removals_owed_v1') ?? '[]') as unknown[];

/** Nothing of it is left, but its chat, which is in no project and has its old date, and its own store. */
async function expectGone(kind: Kind, owner: Owner, before: ReturnType<typeof stored>) {
  expect(stored(kind, owner)).toEqual({
    row: [], histories: [], cursors: [], filings: [], links: [], members: [], subjects: [],
    chats: before.chats.map((chat) => ({ ...(chat as object), projectId: null })),
  });
  expect(await repos().docMountPoints.findById(owner.ownStore)).not.toBeNull();
  expect(await repos().docMountPoints.findById(owner.store)).not.toBeNull();
}

/** Runs `work` while the database refuses a kind of change. */
async function refusing<T>(db: ReturnType<typeof main>, change: string, work: () => Promise<T>): Promise<T> {
  db.exec(`CREATE TEMP TRIGGER refuse_it BEFORE ${change} BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  try { return await work(); } finally { db.exec('DROP TRIGGER refuse_it'); }
}

beforeAll(async () => {
  instance = await startRealInstance('project-group-delete', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);
afterAll(async () => { await instance?.stop(); });

describe.each(['project', 'group'] as const)('a %s', (kind) => {
  it('goes with all that is its own, and leaves what belongs to others', async () => {
    const other = await furnished(kind);
    const owner = await furnished(kind);
    await link(kind, other.id, owner.store);
    const [before, others] = [stored(kind, owner), stored(kind, other)];
    mockPublishRealtime.mockClear();

    expect(await remove(kind, owner.id)).toMatchObject({ status: 200, body: { success: true } });

    await expectGone(kind, owner, before);
    expect(stored(kind, other)).toEqual(others);
    const hints = mockPublishRealtime.mock.calls.map((call) => call.join(' ').trim());
    expect(hints).toEqual(expect.arrayContaining(kind === 'project' ? ['projects', 'chatLists', 'histories'] : ['histories']));
    expect((await remove(kind, owner.id)).status).toBe(404);
  });

  it('that has nothing goes, and one that is not there is a 404', async () => {
    const { id } = await makeOwner(kind, `Bare ${counter += 1}`);
    expect((await remove(kind, id)).status).toBe(200);
    expect(rows(main(), `SELECT id FROM ${TABLE[kind]} WHERE id = ?`, id)).toEqual([]);
    expect((await remove(kind, randomUUID())).status).toBe(404);
  });

  describe('goes although (L202)', () => {
    it.each([
      ['its properties.json does not parse', async (owner: Owner) => {
        await writeDatabaseDocument(owner.ownStore, 'properties.json', '{ "color": oops');
      }, true],
      ['it names no store', async (owner: Owner) => {
        main().prepare(`UPDATE ${TABLE[kind]} SET officialMountPointId = NULL WHERE id = ?`).run(owner.id);
      }, true],
      ['its own row does not validate', async (owner: Owner) => {
        main().prepare(`UPDATE ${TABLE[kind]} SET name = '' WHERE id = ?`).run(owner.id);
      }, false],
      ['the row of its history does not validate', async (owner: Owner) => {
        main().prepare(`UPDATE histories SET sweepFrom = 'x', sourceProjectIds = 'oops' WHERE id = ?`).run(owner.historyId);
      }, false],
    ])('%s', async (_why, damage, throwsOnRead) => {
      const owner = await furnished(kind);
      await damage(owner);
      if (throwsOnRead) await expect(kind === 'project' ? repos().projects.findById(owner.id) : repos().groups.findById(owner.id)).rejects.toThrow();
      const before = stored(kind, owner);
      expect((await remove(kind, owner.id)).status).toBe(200);
      await expectGone(kind, owner, before);
    });
  });

  // `groups` has no chats: nothing of a group is in that table.
  const steps = [
    ['its row', `DELETE ON main."${TABLE[kind]}"`],
    ['its history', 'DELETE ON main."histories"'],
    ['a cursor', 'DELETE ON main."history_sweep_cursors"'],
    ['a filing', 'DELETE ON main."history_filings"'],
    ...(kind === 'project' ? [
      ['a chat\'s project', 'UPDATE ON main."chats"'],
      ['the list of owed removals', 'INSERT ON main."instance_settings"'],
    ] : []),
  ];
  it.each(steps)('stays as it was when %s cannot be changed (L216)', async (_what, change) => {
    const owner = await furnished(kind);
    const before = stored(kind, owner);
    mockPublishRealtime.mockClear();

    expect((await refusing(main(), change, () => remove(kind, owner.id))).status).toBe(500);

    expect(stored(kind, owner)).toEqual(before);
    expect(owed()).toEqual([]);
    expect(main().inTransaction).toBe(false);
    expect(mockPublishRealtime).not.toHaveBeenCalled();

    // Nothing stands in the way of a second try.
    expect((await remove(kind, owner.id)).status).toBe(200);
    await expectGone(kind, owner, before);
  });

  it.each(['histories', LINKS[kind], kind === 'project' ? 'doc_mount_link_subjects' : 'group_character_members'])(
    'stays as it was while %s cannot be read', async (table) => {
      const owner = await furnished(kind);
      const before = stored(kind, owner);
      const mend = instance.breakTable(table);
      let status: number;
      try { ({ status } = await remove(kind, owner.id)); } finally { mend(); }
      expect(status).toBeGreaterThanOrEqual(500);
      expect(stored(kind, owner)).toEqual(before);
    });

  it('stays gone when the work of another that was open beside its delete is undone', async () => {
    const owner = await furnished(kind);
    const before = stored(kind, owner);
    let asked: ReturnType<typeof remove> | undefined;
    await expect(withAsyncTransaction('main', 'the work of another', async () => {
      asked = outsideConnectionTurn(() => remove(kind, owner.id));
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new Error('undone');
    })).rejects.toThrow('undone');
    expect((await asked!).status).toBe(200);
    await expectGone(kind, owner, before);
  });

  it('is gone, and is said to be, when its store links cannot be deleted after it', async () => {
    const owner = await furnished(kind);
    const { links } = inIndex(kind, owner);
    const answer = await refusing(index(), `DELETE ON main."${LINKS[kind]}"`, () => remove(kind, owner.id));
    expect(answer).toMatchObject({ status: 200, body: { success: true } });
    expect(stored(kind, owner)).toMatchObject({ row: [], histories: [], members: [], subjects: [] });
    expect(inIndex(kind, owner).links).toEqual(links);
  });
});

describe('the chats of a deleted project (L209)', () => {
  it('that do not validate stop naming it too', async () => {
    const owner = await furnished('project');
    main().prepare(`UPDATE chats SET chatType = 'nonsense' WHERE id = ?`).run(owner.chatId);
    expect((await repos().chats.findByProjectId(owner.id)).length).toBe(0);
    const before = stored('project', owner);
    expect((await remove('project', owner.id)).status).toBe(200);
    await expectGone('project', owner, before);
  });

  it('keep it, and it stays, while they cannot be read', async () => {
    const owner = await furnished('project');
    const before = stored('project', owner);
    const mend = instance.breakTable('chats');
    let status: number;
    try { ({ status } = await remove('project', owner.id)); } finally { mend(); }
    expect(status).toBe(500);
    expect(stored('project', owner)).toEqual(before);
  });
});

it('the members of a group that cannot be taken out after its delete do not make it a failure', async () => {
  const owner = await furnished('group');
  const answer = await refusing(index(), 'DELETE ON main."group_character_members"', () => remove('group', owner.id));
  expect(answer.status).toBe(200);
  expect(stored('group', owner)).toMatchObject({ row: [], histories: [], links: [] });
});

it('a file that a deleted project could not be taken off is owed before that is tried, and the answer names its store', async () => {
  const owner = await furnished('project');
  const find = jest.spyOn(Object.getPrototypeOf(repos().docMountFileLinks), 'removeFiledUnder').mockImplementationOnce(async () => {
    // A server that stops here loses nothing. That the debt is in the delete's transaction, the refused steps above show.
    expect(rows(main(), 'SELECT id FROM projects WHERE id = ?', owner.id)).toEqual([]);
    expect(owed()).toEqual([{ kind: 'project', id: owner.id, mountPointId: owner.store }]);
    index().prepare('SELECT * FROM no_such_table');
    return 0;
  });
  let answer;
  try { answer = await remove('project', owner.id); } finally { find.mockRestore(); }
  expect(answer).toMatchObject({ status: 200, body: { owedBy: [{ id: owner.store, reason: 'unwritable' }] } });
  expect(inIndex('project', owner).subjects).toHaveLength(1);
  await settleOwedRemovals();
  expect([inIndex('project', owner).subjects, owed()]).toEqual([[], []]);
});
