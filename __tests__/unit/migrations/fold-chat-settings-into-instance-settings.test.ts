/**
 * @jest-environment node
 *
 * fold-chat-settings-into-instance-settings-v1 — moves the instance-wide
 * preferences from the `chat_settings` row into 25 `instance_settings` keys
 * (refactor 4.17 spec 6, §5.3), against a real SQLite database whose
 * `chat_settings` table and rows are written the way the row's repository
 * wrote them (its DDL from the row schema, JSON columns as text, booleans as
 * 0/1). Which row folds is what every reader read before: the single user's,
 * newest valid first, else the newest repaired; a retired user's row is never
 * read. Existing keys are kept and a rerun changes nothing.
 *
 * Guards: migrations/scripts/fold-chat-settings-into-instance-settings-v1.ts
 */

import path from 'path';
import { readSourceFiles } from '../../helpers/source-tree';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) =>
        !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
  };
});

import { foldChatSettingsIntoInstanceSettingsMigration as migration } from '../../../migrations/scripts/fold-chat-settings-into-instance-settings-v1';
import { migrations } from '../../../migrations/scripts';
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
  older: '22222222-2222-4222-8222-222222222222',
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

/** Overwrite one stored column with raw text, as a legacy or hand-edited row could hold. */
function corruptColumn(id: string, column: string, raw: string) {
  db.prepare(`UPDATE "chat_settings" SET "${column}" = ? WHERE "id" = ?`).run(raw, id);
}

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
  db.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('fold-chat-settings-into-instance-settings-v1', () => {
  it('is registered, introduced in 4.17.0 and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(prettify(migration.id)).toBe('Gathering the household’s standing orders into one ledger…');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('depends on every registered migration that changes a chat_settings column, and each exists', () => {
    const ids = new Set(migrations.map((m) => m.id));
    for (const dep of migration.dependsOn ?? []) expect({ dep, registered: ids.has(dep) }).toEqual({ dep, registered: true });

    const touching = readSourceFiles({ roots: ['migrations/scripts'] })
      .filter(({ rel }) => !rel.endsWith('/index.ts') && !rel.includes('fold-chat-settings'))
      .map(({ text }) => text)
      .filter((source) =>
        // A write to the table: a column added, dropped or rewritten. (A pass
        // that only reads it, as the occurred-at re-zone reads the time zone,
        // reads the frozen table as well after the fold as before.)
        /ALTER TABLE\s+"?chat_settings"?|UPDATE\s+"?chat_settings"?|addColumnIfMissing\(\s*'chat_settings'|table:\s*'chat_settings'|return !sqliteColumnExists\('chat_settings'|\['chat_settings',/i.test(source),
      )
      .map((source) => /id:\s*['"]([^'"]+)['"]|MIGRATION_ID\s*=\s*['"]([^'"]+)['"]/.exec(source))
      .map((match) => match?.[1] ?? match?.[2]);
    for (const id of touching) expect({ id, dependedOn: (migration.dependsOn ?? []).includes(id!) }).toEqual({ id, dependedOn: true });
  });

  it('folds the single user’s row into all 25 keys, read back exactly as the row read', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', {
      timezone: 'Asia/Tokyo',
      customTools: false,
      composerEmoji: false,
      avatarDisplayMode: 'NEVER',
      tagStyles: { 'tag-1': { foregroundColor: '#112233', backgroundColor: '#ddeeff', bold: true } },
      llmLoggingSettings: { enabled: false, retentionDays: 7 },
    });
    await expect(migration.shouldRun()).resolves.toBe(true);

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 25 });
    expect(Object.keys(storedKeys()).sort()).toEqual([...PREFERENCE_KEYS].sort());
    expect(storedKeys()).toMatchObject({
      timezone: 'Asia/Tokyo',
      llmLoggingSettings: { enabled: false, retentionDays: 7 },
      display: { avatarDisplayMode: 'NEVER' },
      composer: { composerEmoji: false },
      pascal: { customTools: false },
    });
    expect(readBack()).toEqual({
      ...defaultInstanceSettings(),
      timezone: 'Asia/Tokyo',
      customTools: false,
      composerEmoji: false,
      avatarDisplayMode: 'NEVER',
      tagStyles: { 'tag-1': expect.objectContaining({ foregroundColor: '#112233', bold: true }) },
      llmLoggingSettings: { enabled: false, retentionDays: 7 },
    });
  });

  it('ignores a retired user’s row, even one newer than the single user’s', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo' });
    storeRow(ROW_IDS.retired, RETIRED_USER_ID, '2026-09-01T00:00:00.000Z', { timezone: 'America/Denver', customTools: false });

    await migration.run();

    expect(readBack()).toMatchObject({ timezone: 'Asia/Tokyo', customTools: true });
  });

  it('prefers an older valid single-user row over a newer invalid one', async () => {
    // Two rows for one user: #120 minted one per load, before UNIQUE("userId").
    db.exec('DROP INDEX IF EXISTS "idx_chat_settings_userId"');
    for (const index of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_settings' AND sql IS NOT NULL`).all()) {
      db.exec(`DROP INDEX "${index.name}"`);
    }
    storeRow(ROW_IDS.older, SINGLE_USER_ID, '2026-05-01T00:00:00.000Z', { timezone: 'Asia/Tokyo', composerEmoji: false });
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'America/Denver' });
    corruptColumn(ROW_IDS.current, 'avatarDisplayMode', 'SIDEWAYS');

    await migration.run();

    expect(readBack()).toMatchObject({ timezone: 'Asia/Tokyo', composerEmoji: false });
  });

  it('repairs the newest row field by field when no row is valid', async () => {
    for (const index of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_settings' AND sql IS NOT NULL`).all()) {
      db.exec(`DROP INDEX "${index.name}"`);
    }
    storeRow(ROW_IDS.older, SINGLE_USER_ID, '2026-05-01T00:00:00.000Z', { timezone: 'Asia/Tokyo' });
    corruptColumn(ROW_IDS.older, 'avatarDisplayMode', 'SIDEWAYS');
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'America/Denver', customTools: false });
    corruptColumn(ROW_IDS.current, 'avatarDisplayMode', 'SIDEWAYS');

    const result = await migration.run();

    expect(result.success).toBe(true);
    // The newest row's values, its refused field at its default.
    expect(readBack()).toMatchObject({ timezone: 'America/Denver', customTools: false, avatarDisplayMode: 'ALWAYS' });
  });

  it('writes nothing, and does not run, when there is no single-user row', async () => {
    storeRow(ROW_IDS.retired, RETIRED_USER_ID, '2026-09-01T00:00:00.000Z', { timezone: 'America/Denver' });

    await expect(migration.shouldRun()).resolves.toBe(false);
    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 0 });
    expect(storedKeys()).toEqual({});
    expect(readBack()).toEqual(defaultInstanceSettings());
  });

  it('keeps a preference key that is already stored', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo', composerEmoji: false });
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('timezone', JSON.stringify('Europe/Paris'));
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('memoryRecall', JSON.stringify({ expandRelated: false }));
    await expect(migration.shouldRun()).resolves.toBe(true);

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 24 });
    expect(readBack()).toMatchObject({ timezone: 'Europe/Paris', composerEmoji: false });
    expect(storedKeys().memoryRecall).toEqual({ expandRelated: false });
  });

  it('runs while any preference key is absent, even with `display` stored', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo' });
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('display', JSON.stringify({ avatarDisplayMode: 'NEVER' }));
    await expect(migration.shouldRun()).resolves.toBe(true);

    await migration.run();

    expect(readBack()).toMatchObject({ timezone: 'Asia/Tokyo', avatarDisplayMode: 'NEVER' });
  });

  it('does nothing on a rerun, and leaves the frozen table as it was', async () => {
    storeRow(ROW_IDS.current, SINGLE_USER_ID, '2026-06-01T00:00:00.000Z', { timezone: 'Asia/Tokyo' });
    const tableBefore = db.prepare('SELECT * FROM "chat_settings"').all();
    await migration.run();
    const keysAfterFirst = storedKeys();

    await expect(migration.shouldRun()).resolves.toBe(false);
    const rerun = await migration.run();

    expect(rerun).toMatchObject({ success: true, itemsAffected: 0 });
    expect(storedKeys()).toEqual(keysAfterFirst);
    expect(db.prepare('SELECT * FROM "chat_settings"').all()).toEqual(tableBefore);
  });

  it('does not run without a chat_settings table', async () => {
    db.exec('DROP TABLE "chat_settings"');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
