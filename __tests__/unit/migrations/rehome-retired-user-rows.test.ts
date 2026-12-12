/**
 * @jest-environment node
 *
 * rehome-retired-user-rows-v1 — gives every row saved under a retired user id
 * to the single user (refactor-4-17-data-model-leftovers §5.7, U1), against
 * real SQLite databases built from the initial schema's own DDL plus the
 * connection-profile name index and the LLM-logs table:
 *
 *   - a retired-id row in every covered owner table moves; the single user's
 *     rows are untouched;
 *   - in the template tables only user-made rows move (a NULL owner too);
 *     built-ins keep their NULL owner;
 *   - `chat_settings`, `folders` and `users` are left alone;
 *   - a colliding profile (any of the three kinds) or tag is renamed, a colliding plugin
 *     config is deleted, a second default profile loses its flag;
 *   - the result message and the one `info` log carry table names and counts
 *     only; progress is reported per table;
 *   - a second run has nothing to do.
 *
 * Guards: migrations/scripts/rehome-retired-user-rows-v1.ts,
 *         lib/database/rehome-owner-rows.ts
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));

jest.mock('../../../migrations/lib/database-utils', () => {
  const state = () => global as Record<string, unknown>;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => state().__testMainDb),
    // The migration closes what this returns, as it would a real connection.
    openLlmLogsDbIfPresent: jest.fn(() => {
      const file = state().__testLogsPath as string | undefined;
      if (!file) return null;
      const Driver = require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'));
      return new Driver(file);
    }),
  };
});

import { rehomeRetiredUserRowsMigration as migration } from '../../../migrations/scripts/rehome-retired-user-rows-v1';
import { migrations } from '../../../migrations/scripts';
import { SQLITE_TABLES } from '../../../migrations/scripts/sqlite-initial-schema';
import { prettify, humanize } from '@/lib/startup/prettify';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import {
  REHOMED_MAIN_OWNER_TABLES,
  REHOMED_LLM_LOGS_OWNER_TABLES,
  OWNER_TABLES_NOT_REHOMED,
} from '@/lib/database/rehome-owner-rows';

const { reportProgress } = jest.requireMock('../../../migrations/lib/progress') as { reportProgress: jest.Mock };
const { logger } = jest.requireMock('../../../migrations/lib/logger') as { logger: Record<string, jest.Mock> };

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const U = SINGLE_USER_ID;
const RETIRED = '2a3b4c5d-0000-4000-8000-0000000000a1';
const ALSO_RETIRED = '2a3b4c5d-0000-4000-8000-0000000000a2';

let main: any;
let logsPath: string;
let tmpDir: string;

const LLM_LOGS_DDL = `CREATE TABLE "llm_logs" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "modelName" TEXT NOT NULL,
  "request" TEXT NOT NULL,
  "response" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
)`;

/** Build every table and index `sqlite-initial-schema-v1` creates, plus the connection-profile name index. */
function buildMainSchema(db: any) {
  for (const table of SQLITE_TABLES) {
    db.exec(table.sql);
    for (const sql of table.indexes ?? []) db.exec(sql);
  }
  db.exec('CREATE UNIQUE INDEX "idx_connection_profiles_userId_name" ON "connection_profiles" ("userId", lower(trim("name")))');
}

let seq = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 9, minute)).toISOString();

/**
 * Insert a row, filling every NOT NULL column without a default with a
 * placeholder so each test states only the columns it is about.
 */
function insert(db: any, table: string, values: Record<string, unknown>): string {
  const row: Record<string, unknown> = { id: nextId(), createdAt: at(seq), updatedAt: at(seq), ...values };
  const columns = db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS dflt FROM pragma_table_info(?)`).all(table) as Array<{
    name: string; type: string; nn: number; dflt: unknown;
  }>;
  for (const column of columns) {
    if (column.name in row || !column.nn || column.dflt !== null) continue;
    row[column.name] = /INT|REAL/i.test(column.type) ? 0 : `${column.name}-${seq}`;
  }
  const names = Object.keys(row);
  db.prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...names.map((n) => row[n]));
  return row.id as string;
}

const ownerOf = (db: any, table: string, id: string) =>
  (db.prepare(`SELECT "userId" AS u FROM "${table}" WHERE id = ?`).get(id) as { u: string | null } | undefined)?.u;
const rowOf = (db: any, table: string, id: string) => db.prepare(`SELECT * FROM "${table}" WHERE id = ?`).get(id);
const strayCount = (db: any, table: string) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "userId" IS NOT ? AND ("isBuiltIn" IS NULL OR "isBuiltIn" = 0)`).get(U) as { n: number }).n;

beforeEach(() => {
  jest.clearAllMocks();
  seq = 0;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-rehome-'));
  main = new Database(':memory:');
  buildMainSchema(main);
  logsPath = path.join(tmpDir, 'quilltap-llm-logs.db');
  const logs = new Database(logsPath);
  logs.exec(LLM_LOGS_DDL);
  logs.close();
  (global as Record<string, unknown>).__testMainDb = main;
  (global as Record<string, unknown>).__testLogsPath = logsPath;
});

afterEach(() => {
  main?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete (global as Record<string, unknown>).__testMainDb;
  delete (global as Record<string, unknown>).__testLogsPath;
});

function withLogs<T>(fn: (db: any) => T): T {
  const db = new Database(logsPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

describe('rehome-retired-user-rows-v1', () => {
  it('is registered, introduced in 4.17.0, resumable and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(migration.id).toBe('rehome-retired-user-rows-v1');
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(migration.resumable).toBe(true);
    expect(migration.dependsOn).toEqual(expect.arrayContaining([
      'sqlite-initial-schema-v1',
      'add-connection-profile-unique-name-index-v1',
      'move-llm-logs-to-separate-db-v1',
    ]));
    expect(prettify(migration.id)).toBe('Bringing stray belongings home to the household');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('covers every owner table of the schema but chat_settings, folders and users', () => {
    const ownerTables = SQLITE_TABLES
      .filter((t) => /"userId"/.test(t.sql))
      .map((t) => t.name)
      // projects and file_permissions lost their owner column or their table
      // in later migrations (cutover-projects-to-store-v1, drop-file-permissions).
      .filter((name) => name !== 'projects' && name !== 'file_permissions');
    expect([...ownerTables].sort()).toEqual(
      [...REHOMED_MAIN_OWNER_TABLES, ...OWNER_TABLES_NOT_REHOMED].filter((t) => t !== 'users').sort(),
    );
    expect(REHOMED_LLM_LOGS_OWNER_TABLES).toEqual(['llm_logs']);
  });

  it('has nothing to do on a database where every row is the single user\'s', async () => {
    insert(main, 'characters', { userId: U, name: 'Odile Marsh' });
    insert(main, 'roleplay_templates', { userId: null, name: 'Built-in', isBuiltIn: 1 });
    withLogs((db) => insert(db, 'llm_logs', { userId: U }));
    expect(await migration.shouldRun()).toBe(false);
  });

  it('wakes for a stray row in the LLM-logs database alone', async () => {
    withLogs((db) => insert(db, 'llm_logs', { userId: RETIRED }));
    expect(await migration.shouldRun()).toBe(true);
  });

  it('re-homes a retired-id row in every covered table and leaves the rest alone', async () => {
    const strays: Record<string, string> = {};
    const kept: Record<string, string> = {};
    for (const table of REHOMED_MAIN_OWNER_TABLES) {
      const isTemplate = table === 'prompt_templates' || table === 'roleplay_templates';
      const extra: Record<string, unknown> = isTemplate ? { isBuiltIn: 0 } : {};
      if (table === 'tags') {
        strays[table] = insert(main, table, { userId: RETIRED, name: 'Gaslight', nameLower: 'gaslight' });
        kept[table] = insert(main, table, { userId: U, name: 'Clockwork', nameLower: 'clockwork' });
      } else if (table === 'connection_profiles') {
        strays[table] = insert(main, table, { userId: RETIRED, name: 'Pneumatic Tube' });
        kept[table] = insert(main, table, { userId: U, name: 'Telegraph' });
      } else if (table === 'plugin_configs') {
        strays[table] = insert(main, table, { userId: RETIRED, pluginName: 'qtap-plugin-almanac', config: '{"a":1}' });
        kept[table] = insert(main, table, { userId: U, pluginName: 'qtap-plugin-barometer', config: '{}' });
      } else if (table === 'tfidf_vocabularies') {
        // profileId references embedding_profiles; those profiles are the single user's.
        const profileFor = () => insert(main, 'embedding_profiles', { userId: U, name: `Vocabulary profile ${seq}` });
        strays[table] = insert(main, table, { userId: RETIRED, profileId: profileFor() });
        kept[table] = insert(main, table, { userId: U, profileId: profileFor() });
      } else if (table === 'embedding_status') {
        strays[table] = insert(main, table, { userId: RETIRED, entityType: 'MEMORY', entityId: nextId(), profileId: nextId() });
        kept[table] = insert(main, table, { userId: U, entityType: 'MEMORY', entityId: nextId(), profileId: nextId() });
      } else {
        strays[table] = insert(main, table, { userId: RETIRED, ...extra });
        kept[table] = insert(main, table, { userId: U, ...extra });
      }
    }
    // A user template with no owner, which findAllForUser could not see.
    const ownerlessTemplate = insert(main, 'prompt_templates', { userId: null, name: 'Orphaned Snippet', isBuiltIn: 0 });
    // Built-ins keep their NULL owner.
    const builtInRoleplay = insert(main, 'roleplay_templates', { userId: null, name: 'Built-in Ballad', isBuiltIn: 1 });
    const builtInPrompt = insert(main, 'prompt_templates', { userId: null, name: 'Built-in Snippet', isBuiltIn: 1 });
    // Tables left out.
    const settings = insert(main, 'chat_settings', { userId: RETIRED });
    const folder = insert(main, 'folders', { userId: RETIRED, path: '/maps/', name: 'maps' });
    const user = insert(main, 'users', { email: 'old@example.invalid' });
    const strayLog = withLogs((db) => insert(db, 'llm_logs', { userId: RETIRED }));
    const keptLog = withLogs((db) => insert(db, 'llm_logs', { userId: U }));
    const singleUserRowBefore = rowOf(main, 'characters', kept.characters);

    expect(await migration.shouldRun()).toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    for (const table of REHOMED_MAIN_OWNER_TABLES) {
      expect({ table, owner: ownerOf(main, table, strays[table]) }).toEqual({ table, owner: U });
      expect({ table, owner: ownerOf(main, table, kept[table]) }).toEqual({ table, owner: U });
    }
    expect(rowOf(main, 'characters', kept.characters)).toEqual(singleUserRowBefore);
    expect(ownerOf(main, 'prompt_templates', ownerlessTemplate)).toBe(U);
    expect(ownerOf(main, 'roleplay_templates', builtInRoleplay)).toBeNull();
    expect(ownerOf(main, 'prompt_templates', builtInPrompt)).toBeNull();
    expect(ownerOf(main, 'chat_settings', settings)).toBe(RETIRED);
    expect(ownerOf(main, 'folders', folder)).toBe(RETIRED);
    expect(main.prepare('SELECT id FROM users WHERE id = ?').get(user)).toBeDefined();
    withLogs((db) => {
      expect(ownerOf(db, 'llm_logs', strayLog)).toBe(U);
      expect(ownerOf(db, 'llm_logs', keptLog)).toBe(U);
    });

    // One stray per main table, two in prompt_templates (the ownerless one), one log.
    expect(result.itemsAffected).toBe(REHOMED_MAIN_OWNER_TABLES.length + 1 + 1);
    expect(result.message).toContain('characters 1');
    expect(result.message).toContain('prompt_templates 2');
    expect(result.message).toContain('llm_logs 1');

    // Progress once per table, both databases counted together.
    const total = REHOMED_MAIN_OWNER_TABLES.length + REHOMED_LLM_LOGS_OWNER_TABLES.length;
    expect(reportProgress).toHaveBeenCalledTimes(total);
    expect(reportProgress).toHaveBeenLastCalledWith(total, total, 'tables');

    // One info log, of table names and counts only.
    expect(logger.info).toHaveBeenCalledTimes(1);
    const [, context] = logger.info.mock.calls[0];
    expect(context.rehomed).toEqual(expect.objectContaining({ characters: 1, prompt_templates: 2 }));
    const logged = JSON.stringify(logger.info.mock.calls) + JSON.stringify(logger.debug.mock.calls);
    expect(logged).not.toContain(RETIRED);
    expect(logged).not.toContain(strays.characters);
    expect(logged).not.toContain('Gaslight');

    // Idempotent.
    for (const table of ['prompt_templates', 'roleplay_templates']) expect(strayCount(main, table)).toBe(0);
    expect(await migration.shouldRun()).toBe(false);
    const again = await migration.run();
    expect(again.success).toBe(true);
    expect(again.itemsAffected).toBe(0);
  });

  it('renames a colliding connection profile, oldest first, and keeps the single user\'s name', async () => {
    const mine = insert(main, 'connection_profiles', { userId: U, name: 'Telegraph', createdAt: at(50) });
    const older = insert(main, 'connection_profiles', { userId: RETIRED, name: 'telegraph ', createdAt: at(1) });
    const newer = insert(main, 'connection_profiles', { userId: ALSO_RETIRED, name: 'TELEGRAPH', createdAt: at(2) });
    const free = insert(main, 'connection_profiles', { userId: RETIRED, name: 'Semaphore', createdAt: at(3) });

    const result = await migration.run();

    expect(result.success).toBe(true);
    const name = (id: string) => (rowOf(main, 'connection_profiles', id) as { name: string }).name;
    expect(name(mine)).toBe('Telegraph');
    expect(name(older)).toBe('telegraph (2)');
    expect(name(newer)).toBe('TELEGRAPH (3)');
    expect(name(free)).toBe('Semaphore');
    expect(result.message).toContain('connection_profiles 3 (2 renamed)');
  });

  it.each(['image_profiles', 'embedding_profiles'])(
    'renames a colliding %s row, as image and embedding names are unique too (profile kernel Phase 8)',
    async (table) => {
      const mine = insert(main, table, { userId: U, name: 'Lantern', createdAt: at(50) });
      const moved = insert(main, table, { userId: RETIRED, name: ' lantern', createdAt: at(1) });
      const free = insert(main, table, { userId: RETIRED, name: 'Magic', createdAt: at(2) });

      const result = await migration.run();

      expect(result.success).toBe(true);
      const name = (id: string) => (rowOf(main, table, id) as { name: string }).name;
      expect(name(mine)).toBe('Lantern');
      expect(name(moved)).toBe('lantern (2)');
      expect(name(free)).toBe('Magic');
      expect(result.message).toContain(`${table} 2 (1 renamed)`);
    },
  );

  it('renames a colliding tag, writing name and nameLower', async () => {
    insert(main, 'tags', { userId: U, name: 'Gaslight', nameLower: 'gaslight' });
    const stray = insert(main, 'tags', { userId: RETIRED, name: 'GasLight', nameLower: 'gaslight' });
    const free = insert(main, 'tags', { userId: RETIRED, name: 'Fog', nameLower: 'fog' });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(rowOf(main, 'tags', stray)).toEqual(expect.objectContaining({ userId: U, name: 'GasLight (2)', nameLower: 'gaslight (2)' }));
    expect(rowOf(main, 'tags', free)).toEqual(expect.objectContaining({ userId: U, name: 'Fog', nameLower: 'fog' }));
  });

  it('deletes a retired plugin config the single user already has, and moves one it lacks', async () => {
    const mine = insert(main, 'plugin_configs', { userId: U, pluginName: 'qtap-plugin-almanac', config: '{"mine":true}' });
    const duplicate = insert(main, 'plugin_configs', { userId: RETIRED, pluginName: 'qtap-plugin-almanac', config: '{"old":true}' });
    const first = insert(main, 'plugin_configs', { userId: RETIRED, pluginName: 'qtap-plugin-barometer', config: '{"n":1}', createdAt: at(1) });
    const second = insert(main, 'plugin_configs', { userId: ALSO_RETIRED, pluginName: 'qtap-plugin-barometer', config: '{"n":2}', createdAt: at(2) });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(rowOf(main, 'plugin_configs', mine)).toEqual(expect.objectContaining({ userId: U, config: '{"mine":true}' }));
    expect(rowOf(main, 'plugin_configs', duplicate)).toBeUndefined();
    expect(ownerOf(main, 'plugin_configs', first)).toBe(U);
    expect(rowOf(main, 'plugin_configs', second)).toBeUndefined();
    expect(result.message).toContain('plugin_configs 1 (2 duplicate deleted)');
  });

  it('keeps one default per profile kind: the single user\'s, else the oldest moved one', async () => {
    const myDefault = insert(main, 'image_profiles', { userId: U, name: 'Daguerreotype', isDefault: 1 });
    const strayDefault = insert(main, 'image_profiles', { userId: RETIRED, name: 'Tintype', isDefault: 1 });
    const firstEmbedding = insert(main, 'embedding_profiles', { userId: RETIRED, name: 'Index A', isDefault: 1, createdAt: at(1) });
    const secondEmbedding = insert(main, 'embedding_profiles', { userId: ALSO_RETIRED, name: 'Index B', isDefault: 1, createdAt: at(2) });

    const result = await migration.run();

    expect(result.success).toBe(true);
    const isDefault = (table: string, id: string) => (rowOf(main, table, id) as { isDefault: number }).isDefault;
    expect(isDefault('image_profiles', myDefault)).toBe(1);
    expect(isDefault('image_profiles', strayDefault)).toBe(0);
    expect(isDefault('embedding_profiles', firstEmbedding)).toBe(1);
    expect(isDefault('embedding_profiles', secondEmbedding)).toBe(0);
    expect(ownerOf(main, 'image_profiles', strayDefault)).toBe(U);
  });

  it('runs without an LLM-logs database', async () => {
    delete (global as Record<string, unknown>).__testLogsPath;
    insert(main, 'chats', { userId: RETIRED });
    expect(await migration.shouldRun()).toBe(true);
    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.message).toContain('chats 1');
  });
});
