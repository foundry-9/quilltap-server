/**
 * A character, project or group that could not be made leaves no document store
 * behind (refactor 5.1, S14.P4). `create` took its row out when the store could
 * not be filled and left the store, so each further try made one more. A store
 * that was here before is not the create's to remove. A real instance; refusals
 * are made with a trigger, so that each fails as SQLite fails it.
 */

const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  ...jest.requireActual('@/lib/realtime/bus'),
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { deleteStore } from '@/lib/mount-index/store-admin';
import { deleteStoreCascade } from '@/lib/mount-index/delete-store-cascade';
import { getRepositories } from '@/lib/repositories/factory';

jest.setTimeout(60_000);

let instance: RealInstance | undefined;
const repos = () => getRepositories();
const main = () => getRawDatabase()!;
const index = () => getRawMountIndexDatabase()!;
type Kind = 'characters' | 'projects' | 'groups';
const KINDS: Kind[] = ['characters', 'projects', 'groups'];

const make = (kind: Kind, options?: { id: string }) => (repos()[kind].create as (data: unknown, options?: unknown) => Promise<{ id: string }>)(
  kind === 'characters' ? { name: 'Hesper', controlledBy: 'llm', description: 'Keeps the lamps.' } : { name: 'Hesper', description: 'The lamps.', state: {} }, options,
);
const failureOf = (work: Promise<unknown>) => work.then(() => 'made', (error: Error) => error.message);
const stores = () => index().prepare('SELECT name FROM doc_mount_points ORDER BY name').pluck().all();
/** Remove stores that a test left on purpose. */
const clear = (names: unknown[]) => names.forEach((name) =>
  deleteStoreCascade(index().prepare('SELECT id FROM doc_mount_points WHERE name = ?').pluck().get(name) as string));
const rows = (kind: Kind) => main().prepare(`SELECT COUNT(*) FROM "${kind}"`).pluck().get();
const strayRows = () => ['doc_mount_file_links', 'doc_mount_folders', 'project_doc_mount_links', 'group_doc_mount_links'].map((table) =>
  index().prepare(`SELECT COUNT(*) FROM ${table} WHERE mountPointId NOT IN (SELECT id FROM doc_mount_points)`).pluck().get());

/** Runs `work` while a database refuses a kind of change. */
async function refusing<T>(db: ReturnType<typeof main>, name: string, change: string, work: () => Promise<T>): Promise<T> {
  db.exec(`CREATE TEMP TRIGGER ${name} BEFORE ${change} BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`);
  try { return await work(); } finally { db.exec(`DROP TRIGGER ${name}`); }
}
/** Lets `after` more files in, and refuses the rest. */
const withoutRoom = <T>(after: number, work: () => Promise<T>) => {
  const there = index().prepare('SELECT COUNT(*) FROM doc_mount_file_links').pluck().get() as number;
  return refusing(index(), 'no_room', `INSERT ON doc_mount_file_links WHEN (SELECT COUNT(*) FROM doc_mount_file_links) >= ${there + after}`, work);
};

beforeAll(async () => { instance = await startRealInstance('create-leaves-no-store', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

describe.each(KINDS)('%s: a create whose store cannot be filled', (kind) => {
  it.each([['its first file', 0], ['its second file', 1]])('leaves no row and no store, however often, when %s is refused', async (_which, after) => {
    const before = { stores: stores(), rows: rows(kind) };
    for (let time = 0; time < 2; time++) {
      expect(await withoutRoom(after, () => failureOf(make(kind)))).toMatch(/disk is full/);
      expect({ stores: stores(), rows: rows(kind) }).toEqual(before);
    }
    expect(strayRows()).toEqual([0, 0, 0, 0]);
  });

  it('names a store that cannot be removed', async () => {
    const before = stores();
    const message = await refusing(index(), 'keep', 'DELETE ON doc_mount_points', () => withoutRoom(0, () => failureOf(make(kind))));
    const left = stores().filter((name) => !before.includes(name));
    expect(left).toHaveLength(1);
    expect(message).toMatch(/disk is full/);
    expect(message).toContain(`the document store "${left[0]}"`);
    clear(left);
  });

  it('names its row when that cannot be removed, and keeps the store only if the row points at it', async () => {
    const before = { stores: stores(), rows: rows(kind) as number };
    const message = await refusing(main(), 'keep', `DELETE ON ${kind}`, () => withoutRoom(0, () => failureOf(make(kind))));
    expect(message).toContain('"Hesper"');
    expect(rows(kind)).toBe(before.rows + 1);
    // A character's first file is its scaffold's, written before the row points at the vault: nobody's store goes.
    expect(stores()).toHaveLength(before.stores.length + (kind === 'characters' ? 0 : 1));
    expect(message).not.toContain('the document store');
    main().prepare(`DELETE FROM "${kind}" WHERE name = 'Hesper'`).run();
    clear(stores().filter((name) => !before.stores.includes(name)));
  });
});

describe('a store that was here before', () => {
  it.each(['projects', 'groups'] as const)('is kept, with its file and its link, when a create of %s adopted it and failed', async (kind) => {
    const id = crypto.randomUUID();
    const name = `${kind === 'projects' ? 'Project' : 'Group'} Files: Hesper`;
    const store = await repos().docMountPoints.create({
      name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
      lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never);
    const links = kind === 'projects' ? repos().projectDocMountLinks : repos().groupDocMountLinks;
    await links.link(id, store.id);

    expect(await withoutRoom(0, () => failureOf(make(kind, { id })))).toMatch(/disk is full/);
    expect(stores()).toContain(name);
    const table = kind === 'projects' ? 'project_doc_mount_links' : 'group_doc_mount_links';
    expect(index().prepare(`SELECT COUNT(*) FROM ${table} WHERE mountPointId = ?`).pluck().get(store.id)).toBe(1);

    // The premise: with room, the same create does adopt it.
    await make(kind, { id });
    expect((await repos()[kind].findByIdRaw(id))!.officialMountPointId).toBe(store.id);
  });

  it("is kept when it is another character's old vault of the same name", async () => {
    const old = await make('characters');
    await repos().characters.delete(old.id);
    const before = stores();
    expect(await withoutRoom(0, () => failureOf(make('characters')))).toMatch(/disk is full/);
    expect(stores()).toEqual(before);
  });
});

it('a store that is deleted leaves the list of an open window', async () => {
  const { id } = await make('characters');
  const vault = (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;
  await repos().characters.delete(id);
  mockPublishRealtime.mockClear();
  await deleteStore(vault);
  expect(mockPublishRealtime.mock.calls).toEqual([['mountPoints']]);
});
