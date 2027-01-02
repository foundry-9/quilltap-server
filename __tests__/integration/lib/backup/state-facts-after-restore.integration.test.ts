/**
 * What a restore and a wipe do with the facts an instance keeps about itself
 * (refactor 5.1, S15.P3, L288): those of this database stay, those of the data
 * go with the data. On a real instance.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// A restored chat is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// The step after the characters and chats, where a test cuts the restore short.
jest.mock('@/lib/backup/restore/absent-chats', () => {
  const actual = jest.requireActual('@/lib/backup/restore/absent-chats');
  return { ...actual, withoutRowsOfAbsentChats: jest.fn(actual.withoutRowsOfAbsentChats) };
});

import '../../../helpers/real-instance-mocks';
import fs from 'fs';

import { madeBy, rewriteBackupManifest } from '../../../helpers/backup-manifest';
import { withJobsHeld } from '../../../helpers/jobs-held';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { withoutRowsOfAbsentChats } from '@/lib/backup/restore/absent-chats';
import { deleteAllUserData } from '@/lib/backup/restore/delete-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { deleteInstanceSettingSync, readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { getRepositories } from '@/lib/repositories/factory';
import { enqueueHeadShouldersBackfill } from '@/lib/startup/enqueue-headshoulders-backfill';
import { refreshVaultWardrobe } from '@/lib/startup/refresh-vault-wardrobe';

const GENERAL = 'generalMountPointId';
const NOW = '2026-05-01T12:00:00.000Z';

let instance: RealInstance;
const zips: string[] = [];
const repos = () => getRepositories();
const main = () => getRawDatabase()!;
const read = readInstanceSettingTextSync;
const write = writeInstanceSettingTextSync;
const storeIds = async () => (await repos().docMountPoints.findAll()).map((store) => store.id).sort();
const settings = () => main().prepare('SELECT "key", "value" FROM "instance_settings" ORDER BY "key"').all();

async function backUp(): Promise<string> {
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  zips.push(zipPath);
  return zipPath;
}

beforeAll(async () => { instance = await startRealInstance('state-facts'); }, 240_000);
afterAll(async () => {
  for (const zip of zips) fs.rmSync(zip, { force: true });
  await instance?.stop();
});

it('a replace leaves the version, the workspace id and the sweep time of this instance', async () => {
  const facts = { highest_app_version: '9.8.7', workspaceScopeId: 'this-instance', lastMaintenanceSweepAt: '2026-12-15T21:30:00.000Z' };
  for (const key of Object.keys(facts)) write(key, 'of the backup');
  const zip = await backUp();
  for (const [key, value] of Object.entries(facts)) write(key, value);

  await restore(zip, { mode: 'replace' });

  expect(Object.fromEntries(Object.keys(facts).map((key) => [key, read(key)]))).toEqual(facts);
}, 240_000);

it('a backup from a newer version changes nothing in a replace, and comes in beside with a warning', async () => {
  const { id } = await repos().characters.create({ name: 'Perpetua Finch' } as never);
  const zip = await backUp();
  rewriteBackupManifest(zip, madeBy('99.0.0'));
  const { id: later } = await repos().characters.create({ name: 'Otto Crane' } as never);
  const before = { settings: settings(), stores: await storeIds() };

  await expect(restore(zip, { mode: 'replace' })).rejects.toMatchObject({ code: 'BACKUP_FROM_NEWER_VERSION' });

  expect({ settings: settings(), stores: await storeIds() }).toEqual(before);
  expect((await repos().characters.findAll()).map((row) => row.id)).toEqual(expect.arrayContaining([id, later]));

  const summary = await restore(zip, { mode: 'new-account' });
  expect(summary.warnings.filter((warning) => warning.includes('99.0.0'))).toHaveLength(1);
  expect((await repos().characters.findAll()).filter((row) => row.name === 'Perpetua Finch')).toHaveLength(2);
}, 240_000);

it('Delete All Data takes the facts of the data, and leaves those of the database', async () => {
  write('woken_memories_repaired_v1', 'true');
  write('commonplace_files_owed_v1', '[["a","b"]]');
  write('wardrobe_folder_migrated_v1', 'true');
  write('highest_app_version', '9.8.7');

  await withJobsHeld(() => deleteAllUserData());

  expect(read('woken_memories_repaired_v1')).toBeNull();
  expect(read('commonplace_files_owed_v1')).toBeNull();
  expect(read('wardrobe_folder_migrated_v1')).toBe('true');
  expect(read('highest_app_version')).toBe('9.8.7');
  // The pointers went with their stores, and name the new ones.
  expect(await storeIds()).toContain(read(GENERAL));
}, 240_000);

describe('the pointer of a built-in store, in Import as New Data', () => {
  it.each([
    ['the backup does not carry the store it names', (backedUp: string) => { write(GENERAL, backedUp); }],
    ['the row of that store cannot be written', () => undefined],
  ])('stays when %s, and no new store is made', async (what, before) => {
    const own = read(GENERAL)!;
    const name = `The Common Room ${crypto.randomUUID().slice(0, 8)}`;
    await repos().docMountPoints.update(own, { name } as never);
    before('77777777-7777-4777-8777-777777777777');
    const zip = await backUp();
    write(GENERAL, own);
    const stores = repos().docMountPoints;
    const create = stores.create.bind(stores);
    const spy = jest.spyOn(stores, 'create').mockImplementation(async (...args) => {
      if (what.startsWith('the row') && (args[0] as { name: string }).name.startsWith(name)) throw new Error('disk I/O error');
      return create(...args);
    });
    try {
      await restore(zip, { mode: 'new-account' });
    } finally {
      spy.mockRestore();
    }

    expect(read(GENERAL)).toBe(own);
    expect((await stores.findAll()).filter((store) => store.name.startsWith('Quilltap General'))).toEqual([]);
  }, 240_000);

  it('follows a store that arrived', async () => {
    const own = read(GENERAL)!;
    await restore(await backUp(), { mode: 'new-account' });
    expect(read(GENERAL)).not.toBe(own);
    expect(await storeIds()).toEqual(expect.arrayContaining([own, read(GENERAL)!]));
  }, 240_000);
});

it('a start after a replace does not put old wardrobe rows of this database over a restored vault', async () => {
  const { id } = await repos().characters.create({ name: 'Ottoline Marsh' } as never);
  await repos().wardrobe.create({ characterId: id, title: 'Plum Waistcoat', types: ['top'] } as never);
  const titles = async () => (await repos().wardrobe.findByCharacterId(id)).map((item) => item.title);
  const zip = await backUp();
  // This database never ran the pass, and still holds rows of the retired table under the same character.
  main().exec(`DROP TABLE IF EXISTS "wardrobe_items"; CREATE TABLE "wardrobe_items" (
    "id" TEXT PRIMARY KEY, "characterId" TEXT, "title" TEXT NOT NULL, "description" TEXT, "types" TEXT NOT NULL DEFAULT '[]',
    "appropriateness" TEXT, "isDefault" INTEGER DEFAULT 0, "migratedFromClothingRecordId" TEXT, "componentItemIds" TEXT,
    "archivedAt" TEXT, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL)`);
  main().prepare(`INSERT INTO "wardrobe_items" ("id", "characterId", "title", "types", "createdAt", "updatedAt") VALUES (?, ?, 'Old Hat', '["top"]', ?, ?)`)
    .run(crypto.randomUUID(), id, NOW, NOW);
  deleteInstanceSettingSync('wardrobe_folder_migrated_v1');

  await restore(zip, { mode: 'replace' });
  expect(read('wardrobe_folder_migrated_v1')).toBeNull();
  await refreshVaultWardrobe();

  expect(await titles()).toEqual(['Plum Waistcoat']);
}, 240_000);

describe('the head-and-shoulders pass, which costs a model call for each character it queues', () => {
  const PASS = 'headshoulders_backfill_enqueued_v1';
  const OWED = 'headshoulders_owed_v1';
  const made = async (name: string, headAndShouldersPrompt: string | null = null) => (await repos().characters.create({
    name, physicalDescription: {
      id: crypto.randomUUID(), name: 'As drawn', mediumPrompt: 'A tall man in a grey coat.', headAndShouldersPrompt, createdAt: NOW, updatedAt: NOW,
    },
  } as never)).id;
  const named = async (name: string) => (await repos().characters.findAll()).filter((row) => row.name === name).map((row) => row.id);
  const queued = () => (main().prepare(`SELECT payload FROM background_jobs WHERE type = 'CHARACTER_HEADSHOULDERS_BACKFILL'`).pluck().all() as string[])
    .map((payload) => (JSON.parse(payload) as { characterId: string }).characterId).sort();
  /** The next start. */
  const start = async () => { await enqueueHeadShouldersBackfill(); return queued(); };

  beforeEach(async () => {
    await withJobsHeld(() => deleteAllUserData());
    write(PASS, 'true');
    deleteInstanceSettingSync(OWED);
  });

  /** A backup of two characters, one without the text, from an instance whose pass had or had not run. */
  async function backupOfTwo(passHadRun = false): Promise<string> {
    await made('Perpetua Finch');
    await made('Ottoline Marsh', 'A narrow face, grey eyes.');
    if (!passHadRun) deleteInstanceSettingSync(PASS);
    const zip = await backUp();
    await withJobsHeld(() => deleteAllUserData());
    write(PASS, 'true');
    return zip;
  }

  it('after Import as New Data queues who arrived without the text, and nobody who was here', async () => {
    const zip = await backupOfTwo();
    await made('Otto Crane');
    await restore(zip, { mode: 'new-account' });
    await made('Wilhelmina Tock');

    expect(await start()).toEqual(await named('Perpetua Finch'));
    // Once, and not again at the start after that.
    main().exec('DELETE FROM background_jobs');
    expect(await start()).toEqual([]);
  }, 240_000);

  it('after a replace queues who arrived without the text, and nobody who is made later', async () => {
    const zip = await backupOfTwo();
    await made('Otto Crane');
    await restore(zip, { mode: 'replace' });
    await made('Wilhelmina Tock');

    expect(await start()).toEqual(await named('Perpetua Finch'));
  }, 240_000);

  it.each(['replace', 'new-account'] as const)('queues nobody from a backup whose own pass had run (%s)', async (mode) => {
    const zip = await backupOfTwo(true);
    await restore(zip, { mode });
    expect(await start()).toEqual([]);
  }, 240_000);

  it.each(['replace', 'new-account'] as const)('is owed by a restore that was cut short too (%s)', async (mode) => {
    const zip = await backupOfTwo();
    if (mode === 'new-account') await made('Otto Crane');
    jest.mocked(withoutRowsOfAbsentChats).mockImplementationOnce(() => { throw new Error('the power went'); });
    await expect(restore(zip, { mode })).rejects.toThrow('the power went');
    const arrived = (main().prepare(`SELECT id FROM characters WHERE name IN ('Perpetua Finch', 'Ottoline Marsh')`).pluck().all() as string[]).sort();
    expect(arrived).toHaveLength(2);
    expect((JSON.parse(read(OWED) ?? '[]') as string[]).sort()).toEqual(arrived);
  }, 240_000);

  it('after Delete All Data queues nobody who is made later', async () => {
    await withJobsHeld(() => deleteAllUserData());
    await made('Wilhelmina Tock');
    expect(await start()).toEqual([]);
  }, 240_000);

  it('of an instance that never ran it looks at everybody, as before', async () => {
    await made('Otto Crane');
    deleteInstanceSettingSync(PASS);
    expect(await start()).toEqual(await named('Otto Crane'));
    expect(read(PASS)).toBe('true');
  }, 240_000);
});
