/**
 * drop-chat-settings-table-v1 — drops the `chat_settings` table the 4.17 fold
 * froze, with its two indexes (refactor 4.17 spec 6, §5.3 and Phase 7),
 * against a real SQLite database whose table and rows are written the way the
 * retired repository wrote them.
 *
 * The safety rule: the table is never dropped with an unfolded row in it.
 * With the fold recorded in the ledger the drop folds nothing (a key removed
 * since stays removed); with it unrecorded the drop runs the fold's writes
 * first, in the same transaction. An instance that skipped 4.17 runs the fold
 * and then the drop at one start-up, through the real runner and ledger.
 *
 * Guards: migrations/scripts/drop-chat-settings-table-v1.ts,
 *         migrations/lib/fold-chat-settings-row.ts
 */

import path from 'path';
import { readSourceFiles, stripComments } from '../../helpers/source-tree';
import type { Migration } from '../../../migrations/types';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  beginMigration: jest.fn(),
  endMigration: jest.fn(),
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  const tableExists = (table: string) =>
    !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table);
  return {
    isSQLiteBackend: jest.fn(() => true),
    detectDatabaseBackend: jest.fn(() => 'sqlite'),
    waitForDatabaseReady: jest.fn(async () => true),
    isMainDatabaseEmpty: jest.fn(() => false),
    closeDatabase: jest.fn(async () => undefined),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(tableExists),
    executeSQLite: jest.fn((sql: string, params: unknown[] = []) => {
      db().prepare(sql).run(...params);
    }),
    querySQLite: jest.fn((sql: string, params: unknown[] = []) => db().prepare(sql).all(...params)),
  };
});

import { dropChatSettingsTableMigration as migration } from '../../../migrations/scripts/drop-chat-settings-table-v1';
import { foldChatSettingsIntoInstanceSettingsMigration as fold } from '../../../migrations/scripts/fold-chat-settings-into-instance-settings-v1';
import { migrations } from '../../../migrations/scripts';
import { logger } from '../../../migrations/lib/logger';
import { prettify, humanize } from '@/lib/startup/prettify';
import { classifySchemaColumns, generateDDL } from '@/lib/database/schema-translator';
import { documentToRow } from '@/lib/database/backends/sqlite/json-columns';
import { LegacyChatSettingsRowSchema } from '@/lib/instance-settings/legacy-row';
import { PREFERENCE_KEYS } from '@/lib/instance-settings/keys';
import { assembleInstanceSettings } from '@/lib/instance-settings/preference-rows';
import { defaultInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const RETIRED_USER_ID = '0d0d0d0d-0000-4000-8000-00000000000d';
const ROW_IDS = {
  current: '11111111-1111-4111-8111-111111111111',
  retired: '33333333-3333-4333-8333-333333333333',
};

let db: any;
const kinds = classifySchemaColumns('chat_settings', LegacyChatSettingsRowSchema);

/** Store a row as the repository did: defaults filled, JSON as text, booleans as 0/1. */
function storeRow(id: string, userId: string, updatedAt: string, fields: Record<string, unknown> = {}) {
  const document = { ...defaultInstanceSettings(), id, userId, createdAt: '2026-01-01T00:00:00.000Z', updatedAt, ...fields };
  const row = documentToRow(document as Record<string, unknown>, kinds.jsonColumns);
  for (const column of kinds.booleanColumns) {
    if (typeof row[column] === 'boolean') row[column] = row[column] ? 1 : 0;
  }
  const columns = Object.keys(row);
  db.prepare(
    `INSERT INTO "chat_settings" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  ).run(...columns.map((c) => row[c]));
}

/** Record a migration in the ledger as the runner does. */
function recordInLedger(id: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS "migrations_state" (
    "id" TEXT PRIMARY KEY, "completedAt" TEXT NOT NULL, "quilltapVersion" TEXT NOT NULL,
    "itemsAffected" INTEGER NOT NULL DEFAULT 0, "message" TEXT)`);
  db.prepare('INSERT INTO "migrations_state" ("id", "completedAt", "quilltapVersion") VALUES (?, ?, ?)')
    .run(id, '2026-12-01T00:00:00.000Z', '4.17.0');
}

const tableExists = () =>
  !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_settings'`).get();

/** Every schema object (the table, its indexes, its autoindex) that belongs to the table. */
const tableObjects = (): string[] =>
  db.prepare(`SELECT name FROM sqlite_master WHERE tbl_name = 'chat_settings' ORDER BY name`).all()
    .map((r: { name: string }) => r.name);

const storedKeys = (): Record<string, unknown> =>
  Object.fromEntries(
    db.prepare('SELECT "key", "value" FROM "instance_settings"').all()
      .map((r: { key: string; value: string }) => [r.key, JSON.parse(r.value)]),
  );

/** What `getInstanceSettings()` will read from the keys now stored. */
const readBack = () => assembleInstanceSettings(db.prepare('SELECT "key", "value" FROM "instance_settings"').all());

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  for (const statement of generateDDL('chat_settings', LegacyChatSettingsRowSchema)) db.exec(statement);
  // The repository layer's two indexes come with the generated DDL; the
  // initial schema's UNIQUE("userId") autoindex is added here.
  db.exec('CREATE UNIQUE INDEX "chat_settings_userId_unique" ON "chat_settings" ("userId")');
  db.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('drop-chat-settings-table-v1', () => {
  it('is registered, introduced in 4.18.0 and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(migration.introducedInVersion).toBe('4.18.0');
    expect(prettify(migration.id)).toBe('Clearing out the old orders-book now the ledger holds everything');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('runs after every migration that reads or writes chat_settings', () => {
    const ids = new Set(migrations.map((m) => m.id));
    for (const dep of migration.dependsOn ?? []) expect({ dep, registered: ids.has(dep) }).toEqual({ dep, registered: true });
    expect(migration.dependsOn).toContain(fold.id);

    // A pass that names the table in code (not only in a comment) is the fold,
    // one of the fold's dependencies, or one of the drop's.
    const before = new Set([fold.id, ...(fold.dependsOn ?? []), ...(migration.dependsOn ?? [])]);
    const naming = readSourceFiles({ roots: ['migrations/scripts'] })
      .filter(({ rel }) => !rel.endsWith('/index.ts') && !rel.includes('drop-chat-settings-table'))
      .map(({ text }) => text)
      .filter((source) => stripComments(source).includes('chat_settings'))
      .map((source) => /id:\s*['"]([^'"]+)['"]|MIGRATION_ID\s*=\s*['"]([^'"]+)['"]/.exec(source))
      .map((match) => match?.[1] ?? match?.[2]);
    expect(naming.length).toBeGreaterThan(30);
    for (const id of naming) expect({ id, runsFirst: before.has(id!) }).toEqual({ id, runsFirst: true });
  });

  it('drops the table and every index on it once the fold is recorded, leaving the keys alone', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo' });
    await fold.run();
    recordInLedger(fold.id);
    const keysAfterFold = storedKeys();
    expect(tableObjects()).toEqual(expect.arrayContaining(['chat_settings', 'idx_chat_settings_createdAt', 'idx_chat_settings_userId']));
    await expect(migration.shouldRun()).resolves.toBe(true);

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(tableObjects()).toEqual([]);
    expect(storedKeys()).toEqual(keysAfterFold);
    expect(readBack()).toMatchObject({ timezone: 'Asia/Tokyo' });
  });

  it('does nothing when the table is absent, and a rerun does nothing', async () => {
    recordInLedger(fold.id);
    await migration.run();
    expect(tableExists()).toBe(false);

    await expect(migration.shouldRun()).resolves.toBe(false);
    const rerun = await migration.run();

    expect(rerun).toMatchObject({ success: true, itemsAffected: 0 });
    expect(tableExists()).toBe(false);
  });

  it('folds an unfolded single-user row first when the fold is not recorded', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', {
      timezone: 'Asia/Tokyo',
      customTools: false,
      avatarDisplayMode: 'NEVER',
    });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toMatch(/first folded 25 preference key/);
    expect(tableExists()).toBe(false);
    expect(Object.keys(storedKeys()).sort()).toEqual([...PREFERENCE_KEYS].sort());
    expect(readBack()).toEqual({ ...defaultInstanceSettings(), timezone: 'Asia/Tokyo', customTools: false, avatarDisplayMode: 'NEVER' });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/fold had not run/),
      expect.objectContaining({ written: 25 }),
    );
  });

  it('keeps stored keys over the row when it folds first', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo', composerEmoji: false });
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('timezone', JSON.stringify('Europe/Paris'));

    await migration.run();

    expect(tableExists()).toBe(false);
    expect(readBack()).toMatchObject({ timezone: 'Europe/Paris', composerEmoji: false });
  });

  it('does not fold again when the fold is recorded, so a key removed since stays removed', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo' });
    await fold.run();
    recordInLedger(fold.id);
    // A replace restore of an archive without it deleted the key since.
    db.prepare('DELETE FROM "instance_settings" WHERE "key" = ?').run('timezone');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).not.toMatch(/folded/);
    expect(tableExists()).toBe(false);
    expect(storedKeys()).not.toHaveProperty('timezone');
    expect(readBack().timezone).toBe(defaultInstanceSettings().timezone);
  });

  it('drops rows under retired user ids unread', async () => {
    storeRow(ROW_IDS.retired, RETIRED_USER_ID, '2026-09-01T00:00:00.000Z', { timezone: 'America/Denver' });

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(tableExists()).toBe(false);
    expect(storedKeys()).toEqual({});
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringMatching(/retired user ids/),
      expect.objectContaining({ otherOwnerRows: 1 }),
    );
  });

  it('folds the row of a user still under a pre-2.8 id, about to be adopted as the single user', async () => {
    db.exec('CREATE TABLE "users" ("id" TEXT PRIMARY KEY, "email" TEXT)');
    db.prepare('INSERT INTO "users" ("id", "email") VALUES (?, ?)').run(RETIRED_USER_ID, 'user@localhost.localdomain');
    storeRow(ROW_IDS.retired, RETIRED_USER_ID, '2026-09-01T00:00:00.000Z', { timezone: 'America/Denver', composerEmoji: false });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toMatch(/first folded 25 preference key/);
    expect(tableExists()).toBe(false);
    expect(readBack()).toMatchObject({ timezone: 'America/Denver', composerEmoji: false });
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringMatching(/retired user ids/), expect.anything());
  });

  it('still drops another id\'s row unread when the single user exists', async () => {
    db.exec('CREATE TABLE "users" ("id" TEXT PRIMARY KEY, "email" TEXT)');
    db.prepare('INSERT INTO "users" ("id", "email") VALUES (?, ?)').run(SINGLE_USER_ID, 'user@localhost.localdomain');
    db.prepare('INSERT INTO "users" ("id", "email") VALUES (?, ?)').run(RETIRED_USER_ID, 'someone@example.com');
    storeRow(ROW_IDS.retired, RETIRED_USER_ID, '2026-09-01T00:00:00.000Z', { timezone: 'America/Denver' });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(tableExists()).toBe(false);
    expect(storedKeys()).toEqual({});
  });

  it('does not adopt a row when the user under another id has a different email', async () => {
    db.exec('CREATE TABLE "users" ("id" TEXT PRIMARY KEY, "email" TEXT)');
    db.prepare('INSERT INTO "users" ("id", "email") VALUES (?, ?)').run(RETIRED_USER_ID, 'someone@example.com');
    storeRow(ROW_IDS.retired, RETIRED_USER_ID, '2026-09-01T00:00:00.000Z', { timezone: 'America/Denver' });

    await migration.run();

    expect(storedKeys()).toEqual({});
  });

  it('drops nothing when the fold it has to run first fails', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo' });
    db.exec('DROP TABLE "instance_settings"');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/instance_settings/);
    expect(tableExists()).toBe(true);
    expect(tableObjects()).toEqual(expect.arrayContaining(['idx_chat_settings_createdAt', 'idx_chat_settings_userId']));
  });
});

describe('an instance that skipped 4.17: fold then drop at one start-up', () => {
  /** The real runner and ledger, over a registry holding the two passes, drop first. */
  async function runStartup(): Promise<{ success: boolean; ran: string[] }> {
    let outcome: { success: boolean; ran: string[] } = { success: false, ran: [] };
    await new Promise<void>((resolve, reject) => {
      jest.isolateModules(() => {
        jest.doMock('../../../migrations/scripts', () => ({ migrations: [migration, fold] as Migration[] }));
        const { MigrationRunner } = require('../../../migrations');
        new MigrationRunner()
          .runMigrations()
          .then((result: { success: boolean; results: Array<{ id: string }> }) => {
            outcome = { success: result.success, ran: result.results.map((r) => r.id) };
            resolve();
          })
          .catch(reject);
      });
    });
    return outcome;
  }

  const ledger = (): string[] =>
    db.prepare('SELECT "id" FROM "migrations_state" ORDER BY "id"').all().map((r: { id: string }) => r.id);

  it('folds the row into keys, then drops the table, in dependency order', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo', composerUnicode: false });
    storeRow(ROW_IDS.retired, RETIRED_USER_ID, '2026-09-01T00:00:00.000Z', { timezone: 'America/Denver' });

    const first = await runStartup();

    expect(first).toEqual({ success: true, ran: [fold.id, migration.id] });
    expect(ledger()).toEqual([migration.id, fold.id].sort());
    expect(tableExists()).toBe(false);
    expect(Object.keys(storedKeys()).sort()).toEqual([...PREFERENCE_KEYS].sort());
    expect(readBack()).toMatchObject({ timezone: 'Asia/Tokyo', composerUnicode: false });
    // The drop found the fold recorded, so it folded nothing itself.
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringMatching(/fold had not run/), expect.anything());

    const keysAfter = storedKeys();
    const second = await runStartup();

    expect(second).toEqual({ success: true, ran: [] });
    expect(storedKeys()).toEqual(keysAfter);
  });

  it('drops the table of an instance with no single-user row, writing no keys', async () => {
    storeRow(ROW_IDS.retired, RETIRED_USER_ID, '2026-09-01T00:00:00.000Z', { timezone: 'America/Denver' });

    const result = await runStartup();

    expect(result).toEqual({ success: true, ran: [migration.id] });
    expect(tableExists()).toBe(false);
    expect(storedKeys()).toEqual({});
  });
});
