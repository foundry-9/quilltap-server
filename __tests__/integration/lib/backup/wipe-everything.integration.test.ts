/**
 * Delete All Data and the wipe of a replace restore delete by table
 * (refactor 5.1, S11.P12). Both used to read the rows through the repositories
 * and delete each one they got back. A row that did not validate was not among
 * them, so it stayed, the API key with it, and the summary said nothing.
 *
 * On a real instance: the rows are damaged in the tables, and a table that
 * cannot be cleared is one with a trigger that refuses.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
// A mount index that could not be opened, when a test says so.
const mockMountIndex = { degraded: false };
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => {
  const actual = jest.requireActual('@/lib/database/backends/sqlite/mount-index-client');
  return { ...actual, isMountIndexDegraded: () => mockMountIndex.degraded || actual.isMountIndexDegraded() };
});
const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  ...jest.requireActual('@/lib/realtime/bus'),
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));
const mockPtyManager = { disposeAllSessions: jest.fn(() => 0), disposeChatSessions: jest.fn(() => 0) };
jest.mock('@/lib/terminal/pty-manager', () => ({ ptyManager: mockPtyManager }));
// A restore queues work, and the job child that then starts would run it on this suite's rows.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import fs from 'fs';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';

import '../../../helpers/real-instance-mocks';
import { withJobsHeld } from '../../../helpers/jobs-held';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { INSTANCE_SETTING_KEYS, type InstanceSettingKey, type StateKeyEntry } from '@/lib/instance-settings/keys';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import * as deleteService from '@/lib/backup/restore/delete-service';
import { previewDeleteAllUserData } from '@/lib/backup/restore/delete-service';
import { resumeIntervalSchedulers, suspendIntervalSchedulers } from '@/lib/background-jobs/interval-scheduler';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { memoryIndex } from '@/lib/memory/index-store';
import { coverageOf } from '@/lib/chat/context/compression';
import { getCachedCompression } from '@/lib/services/chat-message/compression-cache.service';
import { runWipe } from '@/lib/backup/restore/wipe';
import { WIPE_PLAN } from '@/lib/backup/restore/wipe-plan';

/** The two wipes as their callers run them: with no job running. */
const deleteAllUserData = (options?: Parameters<typeof deleteService.deleteAllUserData>[0]) =>
  withJobsHeld(() => deleteService.deleteAllUserData(options));
const deleteUserData = (options?: Parameters<typeof deleteService.deleteUserData>[0]) =>
  withJobsHeld(() => deleteService.deleteUserData(options));

let instance: RealInstance;
const zips: string[] = [];

const repos = () => getRepositories();
const main = () => getRawDatabase()!;
const mounts = () => getRawMountIndexDatabase()!;
const count = (db: DatabaseType, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
const rowsOf = (db: DatabaseType, table: string) => db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all();

const seat = (characterId: string) => {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', isActive: true, displayOrder: 0, createdAt: now, updatedAt: now };
};

/** A character with two memories, a chat with two lines, an API key, a profile, a project, a group, a tag and a template. */
async function seed(): Promise<{ characterId: string; chatId: string; memoryIds: string[]; keyId: string }> {
  const { id: characterId } = await repos().characters.create({ userId: SINGLE_USER_ID, name: 'Wilhelmina Tock', description: 'Winds the station clocks.' } as never);
  const { id: chatId } = await repos().chats.create({ title: 'The Station Clocks', participants: [seat(characterId)] } as never);
  for (const content of ['The clock is slow.', 'It is not.']) {
    await repos().chats.addMessage(chatId, { id: crypto.randomUUID(), type: 'message', role: 'USER', content, attachments: [], createdAt: new Date().toISOString() } as never);
  }
  const memoryIds: string[] = [];
  for (const content of ['The clock runs slow in the rain.', 'The key hangs by the door.']) {
    const memory = await repos().memories.create({ characterId, content, summary: content, keywords: [], tags: [], importance: 0.5, source: 'MANUAL', embedding: new Float32Array([1, 0, 0]) } as never);
    memoryIds.push(memory.id);
  }
  const key = await repos().connections.createApiKey({ label: 'Station key', provider: 'OPENAI', key_value: 'not-a-real-key', isActive: true } as never);
  await repos().connections.create({ name: 'Telegraph', provider: 'OPENAI', modelName: 'm', apiKeyId: key.id, parameters: {}, isDefault: false, tags: [] } as never);
  await repos().projects.create({ name: 'The Timetable' } as never);
  await repos().groups.create({ name: 'The Night Shift' } as never);
  await repos().tags.create({ name: 'clocks', nameLower: 'clocks' } as never);
  await repos().promptTemplates.create({ name: 'Mine', content: 'Be punctual.', isBuiltIn: false } as never);
  return { characterId, chatId, memoryIds, keyId: key.id };
}

/** One row of `table`, whatever it means, with no regard to what it points at. */
function fillRow(db: DatabaseType, table: string): void {
  const columns = (db.pragma(`table_info("${table}")`) as Array<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }>)
    .filter((column) => column.pk > 0 || (column.notnull && column.dflt_value === null));
  const valueFor = (type: string) => (/INT|REAL/i.test(type) ? 1 : /BLOB/i.test(type) ? Buffer.from([1]) : crypto.randomUUID());
  db.pragma('foreign_keys = OFF');
  try {
    db.prepare(`INSERT INTO "${table}" (${columns.map((c) => `"${c.name}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
      .run(...columns.map((c) => valueFor(c.type)));
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

const putSetting = (key: string, value: string) =>
  main().prepare('INSERT OR REPLACE INTO instance_settings (key, value) VALUES (?, ?)').run(key, value);
const settingKeys = () => (main().prepare('SELECT key FROM instance_settings').all() as Array<{ key: string }>).map((row) => row.key);

/** Values the schemas refuse, written past the repositories as an older version or a hand edit leaves them. */
function damage(table: string, id: string, column = 'createdAt', value = 'the day before yesterday'): void {
  expect(main().prepare(`UPDATE "${table}" SET "${column}" = ? WHERE "id" = ?`).run(value, id).changes).toBe(1);
}

beforeAll(async () => {
  instance = await startRealInstance('wipe-everything');
}, 240_000);

beforeEach(async () => {
  await deleteAllUserData();
  mockPtyManager.disposeAllSessions.mockReset().mockReturnValue(0);
}, 240_000);

afterAll(async () => {
  for (const zip of zips) fs.rmSync(zip, { force: true });
  await instance?.stop();
});

describe('a row that does not validate (L201)', () => {
  it('is gone after Delete All Data, and is counted', async () => {
    const { chatId, memoryIds, keyId } = await seed();
    damage('api_keys', keyId);
    damage('memories', memoryIds[0]);
    damage('chats', chatId);
    const expected = { characters: 1, chats: 1, memories: 2, apiKeys: 1, tags: 1, projects: 1 };

    const preview = await previewDeleteAllUserData();
    const summary = await deleteAllUserData();

    const tables = ['api_keys', 'memories', 'chats', 'chat_messages', 'chat_messages_fts_map', 'characters', 'connection_profiles'];
    expect(Object.fromEntries(tables.map((table) => [table, count(main(), table)]))).toEqual(Object.fromEntries(tables.map((table) => [table, 0])));
    expect(summary).toMatchObject({ ...expected, profiles: { connection: 1 }, templates: { prompt: 1 } });
    expect(preview).toMatchObject(expected);
  }, 240_000);

  it('is gone after the wipe of a replace restore', async () => {
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    zips.push(zipPath);
    const { characterId, chatId, memoryIds, keyId } = await seed();
    damage('memories', memoryIds[0]);
    damage('chats', chatId);
    damage('characters', characterId);

    await restore(zipPath, { mode: 'replace' });

    for (const table of ['memories', 'chats', 'chat_messages', 'characters']) {
      expect({ table, left: count(main(), table) }).toEqual({ table, left: 0 });
    }
    // A backup holds no keys, so a replace restore leaves those that are here.
    expect((rowsOf(main(), 'api_keys') as Array<{ id: string }>).map((row) => row.id)).toEqual([keyId]);
  }, 240_000);
});

it('takes rows whose owner is already gone', async () => {
  const { characterId, chatId } = await seed();
  main().prepare('DELETE FROM "characters" WHERE "id" = ?').run(characterId);
  main().prepare('DELETE FROM "chats" WHERE "id" = ?').run(chatId);

  const summary = await deleteAllUserData();

  expect(summary.memories).toBe(2);
  expect(count(main(), 'memories')).toBe(0);
  expect(count(main(), 'chat_messages')).toBe(0);
}, 240_000);

describe('a message whose chat is already gone', () => {
  const found = () => (main().prepare(`SELECT COUNT(*) AS n FROM chat_messages_fts WHERE chat_messages_fts MATCH 'pendulum'`).get() as { n: number }).n;
  /** A line stored for `chatId`, whether or not there is such a chat. */
  const line = (chatId: string, content: string) => repos().chats.addMessage(
    chatId, { id: crypto.randomUUID(), type: 'message', role: 'USER', content, attachments: [], createdAt: new Date().toISOString() } as never);

  it('is gone after a wipe, from the search index too', async () => {
    const { chatId } = await seed();
    await line(chatId, 'The pendulum stopped.');
    main().prepare('DELETE FROM "chats" WHERE "id" = ?').run(chatId);
    expect([count(main(), 'chat_messages'), found()]).toEqual([3, 1]);

    await deleteUserData();

    expect([count(main(), 'chat_messages'), count(main(), 'chat_messages_fts_map'), found()]).toEqual([0, 0, 0]);
  }, 240_000);

  it('does not come back when a replace restore brings the chat back', async () => {
    const { chatId } = await seed();
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    zips.push(zipPath);
    await line(chatId, 'The pendulum stopped.');
    main().prepare('DELETE FROM "chats" WHERE "id" = ?').run(chatId);

    await restore(zipPath, { mode: 'replace' });

    const lines = (await repos().chats.getMessages(chatId)).map((m) => (m as { content?: string }).content);
    expect(lines).toEqual(['The clock is slow.', 'It is not.']);
    expect([count(main(), 'chat_messages'), found()]).toEqual([2, 0]);
  }, 240_000);
});

describe('a wipe asked for while jobs may run', () => {
  const wipes = [
    ['Delete All Data', () => deleteService.deleteAllUserData()],
    ['a replace restore', () => deleteService.deleteUserData()],
  ] as const;

  it.each(wipes)('is refused, with nothing deleted and the shells left alone (%s)', async (_which, wipe) => {
    await seed();
    await expect(wipe()).rejects.toThrow(/withJobsSuspended/);
    expect([count(main(), 'characters'), count(main(), 'chats'), count(main(), 'api_keys')]).toEqual([1, 1, 1]);
    expect(mockPtyManager.disposeAllSessions).not.toHaveBeenCalled();
  }, 240_000);

  it('is refused under the lock\'s hold alone, which may end while the wipe runs', async () => {
    await seed();
    await suspendIntervalSchedulers('lock');
    try {
      await expect(deleteService.deleteUserData()).rejects.toThrow(/withJobsSuspended/);
      expect(count(main(), 'characters')).toBe(1);
      await deleteUserData();
      expect(count(main(), 'characters')).toBe(0);
    } finally {
      resumeIntervalSchedulers('lock');
    }
  }, 240_000);
});

describe('a table that cannot be cleared', () => {
  it.each([
    ['main', 'held_mail', () => main()],
    // Kept by the plan, but for its preference keys.
    ['main', 'instance_settings', () => main()],
    ['mount index', 'doc_mount_folders', () => mounts()],
    ['LLM logs', 'log_entries', () => getRawLLMLogsDatabase()!],
  ] as const)('makes the wipe throw, with nothing deleted (%s database, %s)', async (_which, table, db) => {
    const { keyId } = await seed();
    putSetting('timezone', '"Europe/Paris"');
    if (table !== 'instance_settings') fillRow(db(), table);
    db().exec(`CREATE TRIGGER "refuse_wipe" BEFORE DELETE ON "${table}" BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    try {
      const stores = count(mounts(), 'doc_mount_points');
      for (const wipe of [() => deleteAllUserData(), () => deleteUserData()]) {
        await expect(wipe()).rejects.toThrow(/refused/);
        expect((rowsOf(main(), 'api_keys') as Array<{ id: string }>).map((row) => row.id)).toEqual([keyId]);
        for (const kept of ['characters', 'chats', 'projects']) expect({ kept, n: count(main(), kept) }).toEqual({ kept, n: 1 });
        expect(count(main(), 'memories')).toBe(2);
        expect(settingKeys()).toContain('timezone');
        expect(count(mounts(), 'doc_mount_points')).toBe(stores);
      }
    } finally {
      db().exec('DROP TRIGGER "refuse_wipe"');
    }
    await deleteAllUserData();
    expect(count(main(), 'characters')).toBe(0);
  }, 240_000);
});

/** Every table a rule names, with the database it is in. */
const databasesOf = () => ({ main: main(), mountIndex: mounts(), llmLogs: getRawLLMLogsDatabase()! });
const planned = Object.entries(WIPE_PLAN).flatMap(([database, tables]) =>
  Object.entries(tables).map(([table, rule]) => ({ database: database as keyof typeof WIPE_PLAN, table, rule })));

describe('the plan, carried out on every table', () => {
  /** Tables a running instance has that no migration snapshot lists: SQLite's own, and the ledger. */
  const NOT_DATA = /^sqlite_|^chat_messages_fts_(data|idx|content|docsize|config)$|migrations/;

  it('covers every table a running instance has', () => {
    const live = Object.entries(databasesOf()).flatMap(([database, db]) =>
      (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(({ name }) => `${database}.${name}`));
    const ruled = new Set(planned.map(({ database, table }) => `${database}.${table}`));
    expect(live.filter((name) => !ruled.has(name) && !NOT_DATA.test(name.split('.')[1]))).toEqual([]);
  });

  it.each(['delete-data', 'replace'] as const)('empties each table it clears and leaves the others as they are (%s)', async (kind) => {
    const dbs = databasesOf();
    for (const { database, table, rule } of planned) {
      if (rule.action === 'clear' || rule.action === 'clear-where') fillRow(dbs[database], table);
    }
    const goes = ({ rule }: (typeof planned)[number]) => rule.action === 'clear' && (!rule.only || rule.only === kind);
    const kept = planned.filter(({ rule }) => rule.action === 'keep' || (rule.action === 'clear' && rule.only && rule.only !== kind));
    const snapshot = () => Object.fromEntries(kept.map(({ database, table }) => [table, rowsOf(dbs[database], table)]));
    const builtIn = () => main().prepare('SELECT id FROM roleplay_templates WHERE isBuiltIn = 1 ORDER BY id').all();
    putSetting('workspaceScopeId', 'this-instance');
    putSetting('taboo', '{"phrases":[]}');
    const before = { kept: snapshot(), builtIn: builtIn() };
    expect(before.kept.api_keys?.length ?? 0).toBe(kind === 'replace' ? 1 : 0);

    // Not `deleteAllUserData`: it makes the built-in stores again at once.
    const wiped = runWipe(kind);

    expect(planned.filter(goes).filter(({ database, table }) => count(dbs[database], table) > 0)).toEqual([]);
    expect(planned.filter(goes).filter(({ table }) => !(wiped.rows[table] > 0) && table !== 'chat_messages_fts_map')).toEqual([]);
    // A Replace leaves its mark in the same transaction: the restore has not ended (S15.P22).
    expect(main().prepare('DELETE FROM instance_settings WHERE key = ?').run('restore_unfinished_v1').changes).toBe(kind === 'replace' ? 1 : 0);
    // Delete All Data takes the facts that were about the data, the store pointers among them (S15.P3). A restore sees to them itself.
    if (kind === 'delete-data') {
      const aboutTheData = (key: string) => {
        const entry = INSTANCE_SETTING_KEYS[key as InstanceSettingKey];
        return entry !== undefined && 'fact' in entry && (entry as StateKeyEntry).fact.owner === 'data';
      };
      const settings = before.kept.instance_settings as Array<{ key: string }>;
      expect(settings.some(({ key }) => aboutTheData(key))).toBe(true);
      before.kept.instance_settings = settings.filter(({ key }) => !aboutTheData(key));
      // The one fact of the data that may not be missing: it says done (`whenNone`).
      expect(main().prepare('DELETE FROM instance_settings WHERE key = ? AND value = ?').run('headshoulders_backfill_enqueued_v1', 'true').changes).toBe(1);
    }
    expect({ kept: snapshot(), builtIn: builtIn() }).toEqual(before);
    expect(count(main(), 'prompt_templates')).toBe(0);
    if (kind === 'replace') await deleteAllUserData();
  }, 240_000);

  it('clears the preferences and leaves the other instance settings', async () => {
    putSetting('timezone', '"Europe/Paris"');
    putSetting('taboo', '{"phrases":[]}');
    const settingsThen: string[][] = [];
    mockPublishRealtime.mockImplementation((topic) => { if (topic === 'all') settingsThen.push(settingKeys()); });
    try {
      await deleteAllUserData();
    } finally {
      mockPublishRealtime.mockReset();
    }
    const keys = settingKeys();
    // The open windows are told once, when the keys have gone.
    expect(settingsThen).toEqual([keys]);
    expect(keys).toContain('taboo');
    expect(keys).not.toContain('timezone');
  }, 240_000);
});

it('clears the retired tables an instance may still have, but for the rows of archive bundles', async () => {
  main().exec(`CREATE TABLE "wardrobe_items" ("id" TEXT PRIMARY KEY, "characterId" TEXT);
    INSERT INTO "wardrobe_items" VALUES ('coat', 'someone');
    CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "category" TEXT);
    INSERT INTO "files" VALUES ('picture', 'IMAGE'), ('unfiled', NULL), ('bundle', 'ARCHIVE');`);
  try {
    await deleteUserData();
    expect(count(main(), 'wardrobe_items')).toBe(0);
    expect(rowsOf(main(), 'files')).toEqual([{ id: 'bundle', category: 'ARCHIVE' }]);
  } finally {
    main().exec('DROP TABLE "wardrobe_items"; DROP TABLE "files";');
  }
}, 240_000);

it('goes on without a table that does not exist', async () => {
  const { sql } = main().prepare(`SELECT sql FROM sqlite_master WHERE name = 'held_mail'`).get() as { sql: string };
  main().exec('DROP TABLE "held_mail"');
  try {
    await seed();
    expect((await previewDeleteAllUserData()).characters).toBe(1);
    expect((await deleteAllUserData()).characters).toBe(1);
  } finally {
    main().exec(sql);
  }
}, 240_000);

it('goes on without the settings table', async () => {
  await seed();
  main().exec('ALTER TABLE "instance_settings" RENAME TO "settings_aside"');
  try {
    expect(runWipe('delete-data')).toMatchObject({ rows: { characters: 1 }, preferences: 0 });
  } finally {
    main().exec('ALTER TABLE "settings_aside" RENAME TO "instance_settings"');
  }
}, 240_000);

it('counts nothing, and deletes nothing, on an empty instance', async () => {
  const none = { characters: 0, chats: 0, tags: 0, files: 0, memories: 0, apiKeys: 0, projects: 0 };
  expect(await previewDeleteAllUserData()).toMatchObject(none);
  expect(await deleteAllUserData()).toMatchObject(none);
}, 240_000);

it('counts the stored files it deletes', async () => {
  for (const filename of ['one.txt', 'two.txt']) {
    await writeUserUploadToMountStore({ filename, content: Buffer.from(filename), contentType: 'text/plain', subfolder: 'uploads' });
  }
  for (const { id } of mounts().prepare('SELECT id FROM doc_mount_file_links').all() as Array<{ id: string }>) {
    await repos().docMountLinkMeta.upsertLinkMeta(id, { meta: { category: 'DOCUMENT', source: 'UPLOADED', tags: [] } } as never);
  }
  expect((await previewDeleteAllUserData()).files).toBe(2);
  expect((await deleteAllUserData()).files).toBe(2);
  expect((await previewDeleteAllUserData()).files).toBe(0);
}, 240_000);

it('leaves nothing of a wiped memory in the index in memory', async () => {
  const { characterId } = await seed();
  expect((await memoryIndex.shape(characterId, 3)).size).toBe(2);
  await deleteUserData();
  expect((await memoryIndex.shape(characterId, 3)).size).toBe(0);
}, 240_000);

it('forgets the summaries kept in memory when it wipes', async () => {
  const { chatId } = await seed();
  const lines = Array.from({ length: 6 }, (_, i) => ({ role: 'user' as const, content: `Line ${i}` }));
  await repos().chats.update(chatId, {
    compressionCache: {
      result: { compressionApplied: true, compressedHistory: 'The clock was slow.', warnings: [] },
      messageCount: 6,
      createdAt: 1,
      systemPromptHash: 'h',
      scope: '2:all',
      ...coverageOf(lines, 3),
    },
  } as never);
  expect((await getCachedCompression(chatId, lines, '2:all'))?.result.compressedHistory).toBe('The clock was slow.');
  await deleteUserData();
  expect(await getCachedCompression(chatId, lines, '2:all')).toBeUndefined();
}, 240_000);

it('still finds a message written after a wipe', async () => {
  await seed();
  await deleteAllUserData();
  await seed();
  const hits = main().prepare(`SELECT COUNT(*) AS n FROM chat_messages_fts WHERE chat_messages_fts MATCH 'slow'`).get();
  expect(hits).toEqual({ n: 1 });
}, 240_000);

it('ends the live shells while their chats are still there', async () => {
  const { chatId } = await seed();
  const chatsThen: number[] = [];
  mockPtyManager.disposeAllSessions.mockImplementation(() => chatsThen.push(count(main(), 'chats')));
  await deleteUserData();
  expect(chatsThen).toEqual([1]);
  expect(await repos().chats.findById(chatId)).toBeNull();
}, 240_000);

describe('what could not be deleted is said', () => {
  it('names a database that is not open, and wipes the others', async () => {
    await seed();
    const stores = count(mounts(), 'doc_mount_points');
    mockMountIndex.degraded = true;
    let summary: Awaited<ReturnType<typeof deleteAllUserData>>;
    const warnings: string[] = [];
    try {
      summary = await deleteAllUserData();
      await deleteUserData({ warnings });
    } finally {
      mockMountIndex.degraded = false;
    }
    expect(summary.characters).toBe(1);
    expect(summary.warnings).toContainEqual(expect.stringMatching(/document store database \(the mount index\) could not be opened/));
    expect(warnings).toEqual([expect.stringMatching(/document store database \(the mount index\) could not be opened/)]);
    expect(count(main(), 'characters')).toBe(0);
    expect(count(mounts(), 'doc_mount_points')).toBe(stores);
  }, 240_000);

  it('names a database that is not open before anything is deleted (L351)', async () => {
    await seed();
    expect(await previewDeleteAllUserData()).not.toHaveProperty('warnings');
    mockMountIndex.degraded = true;
    let preview: Awaited<ReturnType<typeof previewDeleteAllUserData>>;
    try {
      preview = await previewDeleteAllUserData();
    } finally {
      mockMountIndex.degraded = false;
    }
    expect(preview.characters).toBe(1);
    expect(preview.warnings).toEqual([
      expect.stringMatching(/document store database \(the mount index\) could not be opened.*not counted.*will not be deleted/),
    ]);
  }, 240_000);

  /** An archived character's bundle in the files folder. */
  function layDownBundle(): { folder: string; bundle: string } {
    const id = crypto.randomUUID();
    const sidecar = { id, sha256: 'a'.repeat(64), size: 6, originalFilename: 'Tock.qtap', mimeType: 'application/octet-stream', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
    const folder = path.join(instance.baseDir, 'files', id);
    const bundle = path.join(folder, 'character-archive.qtap');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(bundle, 'sealed');
    fs.writeFileSync(path.join(folder, 'bundle.json'), JSON.stringify(sidecar));
    return { folder, bundle };
  }

  it('counts the bundles it deleted, not the ones it found (L349)', async () => {
    const stuck = layDownBundle();
    layDownBundle();
    const { unlink } = fs.promises;
    const refuse = jest.spyOn(fs.promises, 'unlink').mockImplementation(async (target) => {
      if (String(target).startsWith(stuck.folder)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return unlink(target);
    });
    try {
      const summary = await deleteAllUserData({ keepArchivedCharacterBundles: false });
      expect(summary.warnings).toEqual(['1 archived-character bundle could not be deleted from the files folder.']);
      expect(summary).toMatchObject({ archiveBundles: 1, archiveBundlesKept: false });
    } finally {
      refuse.mockRestore();
    }
    expect(fs.existsSync(stuck.bundle)).toBe(true);
    await deleteAllUserData({ keepArchivedCharacterBundles: false });
  }, 240_000);

  it('spares the archive bundles unless told otherwise, and says when one stays', async () => {
    const { folder, bundle } = layDownBundle();

    expect(await previewDeleteAllUserData()).toMatchObject({ archiveBundles: 1, archiveBundlesKept: true });
    expect(await deleteAllUserData()).toMatchObject({ archiveBundles: 1, archiveBundlesKept: true });
    expect(fs.existsSync(bundle)).toBe(true);

    const unlink = jest.spyOn(fs.promises, 'unlink').mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    try {
      const summary = await deleteAllUserData({ keepArchivedCharacterBundles: false });
      expect(summary.warnings).toEqual(['1 archived-character bundle could not be deleted from the files folder.']);
    } finally {
      unlink.mockRestore();
    }
    expect(fs.existsSync(bundle)).toBe(true);

    expect(await deleteAllUserData({ keepArchivedCharacterBundles: false })).toMatchObject({ archiveBundles: 1, archiveBundlesKept: false });
    expect(fs.existsSync(folder)).toBe(false);
  }, 240_000);
});
