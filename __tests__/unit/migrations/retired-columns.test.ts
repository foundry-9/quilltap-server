/**
 * Add-column migrations whose column a later migration drops (#746, #762).
 *
 * A database born with such a column never recorded the add-column
 * migration, so once the column was dropped, "the column is missing" turned
 * true and the next start put it back. Each stands down once the migration
 * that drops its column is recorded.
 *
 * Guards: migrations/lib/retired-columns.ts and the migrations listed in CASES.
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    sqliteColumnExists: jest.fn((table: string, column: string) => actual.columnExists(mainDb(), table, column)),
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
    addColumnIfMissing: jest.fn(),
    executeSQLite: jest.fn(),
    querySQLite: jest.fn(() => []),
  };
});

import type { Migration } from '../../../migrations/types';
import { addCharacterAliasesFieldMigration } from '../../../migrations/scripts/add-character-aliases-field';
import { addCharacterPronounsFieldMigration } from '../../../migrations/scripts/add-character-pronouns-field';
import { addCharacterClothingRecordsFieldMigration } from '../../../migrations/scripts/add-character-clothing-records-field';
import { addCharacterIdentityFieldMigration } from '../../../migrations/scripts/add-character-identity-field';
import { addCharacterManifestoFieldMigration } from '../../../migrations/scripts/add-character-manifesto-field';
import { addReadPropertiesFromDocumentStoreFieldMigration } from '../../../migrations/scripts/add-read-properties-from-document-store-field';
import { addProjectDefaultImageProfileMigration } from '../../../migrations/scripts/add-project-default-image-profile';
import { addRenderedMarkdownFieldMigration } from '../../../migrations/scripts/add-rendered-markdown-field';
import { addAutoHousekeepingSettingsFieldMigration } from '../../../migrations/scripts/add-auto-housekeeping-settings-field';
import { addMemoryExtractionLimitsFieldMigration } from '../../../migrations/scripts/add-memory-extraction-limits-field';
import { addChatConciergeOverrideMigration } from '../../../migrations/scripts/add-chat-concierge-override';
import { addStateFieldsMigration } from '../../../migrations/scripts/add-state-fields';
import { addProjectAvatarGenerationDefaultMigration } from '../../../migrations/scripts/add-project-avatar-generation-default';
import { addEpisodeExtractionWatermarkMigration } from '../../../migrations/scripts/add-episode-extraction-watermark-v1';
import { addAgentModeFieldsMigration } from '../../../migrations/scripts/add-agent-mode-fields';
import { addStoryBackgroundsFieldsMigration } from '../../../migrations/scripts/add-story-backgrounds-fields';
import { addProjectToolSettingsFieldsMigration } from '../../../migrations/scripts/add-project-tool-settings-fields';
import { createWardrobeItemsTableMigration } from '../../../migrations/scripts/create-wardrobe-items-table';
import { fixChatUpdatedAtTimestampsMigration } from '../../../migrations/scripts/fix-chat-updated-at-timestamps';
import { sqliteInitialSchemaMigration } from '../../../migrations/scripts/sqlite-initial-schema';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

/** [migration, table, the column it adds, the migration that later drops that column] */
const CASES: Array<[Migration, string, string, string]> = [
  [addCharacterAliasesFieldMigration, 'characters', 'aliases', 'cutover-characters-to-vault-v1'],
  [addCharacterPronounsFieldMigration, 'characters', 'pronouns', 'cutover-characters-to-vault-v1'],
  [addCharacterClothingRecordsFieldMigration, 'characters', 'clothingRecords', 'cutover-characters-to-vault-v1'],
  [addCharacterIdentityFieldMigration, 'characters', 'identity', 'cutover-characters-to-vault-v1'],
  [addCharacterManifestoFieldMigration, 'characters', 'manifesto', 'cutover-characters-to-vault-v1'],
  [addReadPropertiesFromDocumentStoreFieldMigration, 'characters', 'readPropertiesFromDocumentStore', 'cutover-characters-to-vault-v1'],
  [addProjectDefaultImageProfileMigration, 'projects', 'defaultImageProfileId', 'cutover-projects-to-store-v1'],
  [addRenderedMarkdownFieldMigration, 'chats', 'renderedMarkdown', 'drop-chat-rendered-markdown-v1'],
  [addAutoHousekeepingSettingsFieldMigration, 'chat_settings', 'autoHousekeepingSettings', 'move-memory-maintenance-settings-v1'],
  [addMemoryExtractionLimitsFieldMigration, 'chat_settings', 'memoryExtractionLimits', 'move-memory-maintenance-settings-v1'],
  [addChatConciergeOverrideMigration, 'chats', 'conciergeOverride', 'drop-chat-concierge-override-v1'],
  [addProjectAvatarGenerationDefaultMigration, 'projects', 'defaultAvatarGenerationEnabled', 'cutover-projects-to-store-v1'],
  [addEpisodeExtractionWatermarkMigration, 'chats', 'episodeExtractionWatermarkMessageId', 'add-memory-extraction-cursors-v1'],
];

let db: any;

function recordInLedger(id: string): void {
  db.exec('CREATE TABLE IF NOT EXISTS "migrations_state" ("id" TEXT PRIMARY KEY)');
  // The initial schema's own ledger table has more columns, some NOT NULL.
  const columns = (db.prepare('PRAGMA table_info("migrations_state")').all() as Array<{ name: string; type: string }>)
    .filter((column) => column.name !== 'id');
  db.prepare(
    `INSERT INTO migrations_state (id${columns.map((c) => `, "${c.name}"`).join('')}) VALUES (?${columns.map(() => ', ?').join('')})`,
  ).run(id, ...columns.map((c) => (/INT/i.test(c.type) ? 1 : '2026-01-01T00:00:00.000Z')));
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
});

describe.each(CASES)('%#', (migration, table, column, dropper) => {
  it(`${migration.id} adds ${table}.${column} to a database that never had it`, async () => {
    db.exec(`CREATE TABLE "${table}" ("id" TEXT PRIMARY KEY)`);
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it(`${migration.id} does not put ${table}.${column} back once ${dropper} is recorded`, async () => {
    db.exec(`CREATE TABLE "${table}" ("id" TEXT PRIMARY KEY)`);
    recordInLedger(dropper);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it(`${migration.id} has nothing to do while the column is there`, async () => {
    db.exec(`CREATE TABLE "${table}" ("id" TEXT PRIMARY KEY, "${column}" TEXT)`);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});

// Two tables, one of which keeps its column: `chats.state` stays, and
// `projects.state` went with the project cutover (#759).
describe('add-state-fields-v1', () => {
  const columnsOf = (table: string): string[] =>
    (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);

  it('adds both columns to a database that has neither', async () => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY); CREATE TABLE "projects" ("id" TEXT PRIMARY KEY)');

    await expect(addStateFieldsMigration.shouldRun()).resolves.toBe(true);
    await addStateFieldsMigration.run();

    expect(columnsOf('chats')).toContain('state');
    expect(columnsOf('projects')).toContain('state');
  });

  it('does not put projects.state back once the project cutover is recorded', async () => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "state" TEXT); CREATE TABLE "projects" ("id" TEXT PRIMARY KEY)');
    recordInLedger('cutover-projects-to-store-v1');

    await expect(addStateFieldsMigration.shouldRun()).resolves.toBe(false);
  });

  it('still adds chats.state after the cutover, and leaves projects alone', async () => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY); CREATE TABLE "projects" ("id" TEXT PRIMARY KEY)');
    recordInLedger('cutover-projects-to-store-v1');

    await expect(addStateFieldsMigration.shouldRun()).resolves.toBe(true);
    await addStateFieldsMigration.run();

    expect(columnsOf('chats')).toContain('state');
    expect(columnsOf('projects')).not.toContain('state');
  });
});

// #762: the same for migrations that add to several tables, of which only
// `projects` lost its columns to the project cutover.
describe.each([
  [addAgentModeFieldsMigration, ['defaultAgentModeEnabled'], 'agentModeEnabled'],
  [
    addStoryBackgroundsFieldsMigration,
    ['storyBackgroundsEnabled', 'staticBackgroundImageId', 'storyBackgroundImageId', 'backgroundDisplayMode'],
    'storyBackgroundImageId',
  ],
] as Array<[Migration, string[], string]>)('%#', (migration, projectColumns, chatColumn) => {
  const columnsOf = (table: string): string[] =>
    (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);

  it(`${migration.id} adds its projects columns to a database that has none of them`, async () => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY); CREATE TABLE "projects" ("id" TEXT PRIMARY KEY)');

    await expect(migration.shouldRun()).resolves.toBe(true);
    await migration.run();

    expect(columnsOf('projects')).toEqual(expect.arrayContaining(projectColumns));
  });

  it(`${migration.id} still adds to chats after the project cutover, and leaves projects alone`, async () => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY); CREATE TABLE "projects" ("id" TEXT PRIMARY KEY)');
    recordInLedger('cutover-projects-to-store-v1');

    await expect(migration.shouldRun()).resolves.toBe(true);
    await migration.run();

    expect(columnsOf('chats')).toContain(chatColumn);
    expect(columnsOf('projects')).toEqual(['id']);
  });

  it(`${migration.id} has nothing to do after the cutover once chats is complete`, async () => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY); CREATE TABLE "projects" ("id" TEXT PRIMARY KEY)');
    await migration.run();
    db.exec('DROP TABLE "projects"; CREATE TABLE "projects" ("id" TEXT PRIMARY KEY)');
    recordInLedger('cutover-projects-to-store-v1');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});

describe('add-project-tool-settings-fields-v1', () => {
  it('adds both columns, and neither once the project cutover is recorded', async () => {
    db.exec('CREATE TABLE "projects" ("id" TEXT PRIMARY KEY)');
    await expect(addProjectToolSettingsFieldsMigration.shouldRun()).resolves.toBe(true);

    recordInLedger('cutover-projects-to-store-v1');
    await expect(addProjectToolSettingsFieldsMigration.shouldRun()).resolves.toBe(false);
    await addProjectToolSettingsFieldsMigration.run();

    expect(db.prepare(`PRAGMA table_info("projects")`).all()).toHaveLength(1);
  });
});

// Tables, not columns. These two answer yes whenever they are unrecorded,
// so the stand-down is in `run`.
describe('create-wardrobe-items-table-v1', () => {
  const hasTable = (): boolean =>
    !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wardrobe_items'`).get();

  it('creates the table', async () => {
    db.exec('CREATE TABLE "characters" ("id" TEXT PRIMARY KEY)');
    await createWardrobeItemsTableMigration.run();
    expect(hasTable()).toBe(true);
  });

  it('records itself without creating the table once the drop is recorded', async () => {
    db.exec('CREATE TABLE "characters" ("id" TEXT PRIMARY KEY)');
    recordInLedger('drop-wardrobe-items-table-v1');

    await expect(createWardrobeItemsTableMigration.shouldRun()).resolves.toBe(true);
    await expect(createWardrobeItemsTableMigration.run()).resolves.toMatchObject({ success: true, itemsAffected: 0 });

    expect(hasTable()).toBe(false);
  });
});

describe('sqlite-initial-schema-v1', () => {
  const tables = (): string[] =>
    (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((t) => t.name);
  const RETIRED: Array<[string, string]> = [
    ['chat_settings', 'drop-chat-settings-table-v1'],
    ['file_permissions', 'drop-file-permissions-v1'],
    ['files', 'drop-files-table-v1'],
    ['folders', 'drop-legacy-folders-table-v1'],
    ['vector_entries', 'retire-memory-vector-entries-v1'],
    ['vector_indices', 'retire-memory-vector-entries-v1'],
  ];

  it('creates every table on a new database, the later-dropped ones included', async () => {
    await expect(sqliteInitialSchemaMigration.shouldRun()).resolves.toBe(true);
    await sqliteInitialSchemaMigration.run();
    expect(tables()).toEqual(expect.arrayContaining(RETIRED.map(([table]) => table)));
    await expect(sqliteInitialSchemaMigration.shouldRun()).resolves.toBe(false);
  });

  it('has nothing to do on a database whose missing tables were all dropped by recorded migrations', async () => {
    await sqliteInitialSchemaMigration.run();
    for (const [table, dropper] of RETIRED) {
      db.exec(`DROP TABLE "${table}"`);
      if (!db.prepare('SELECT 1 FROM migrations_state WHERE id = ?').get(dropper)) recordInLedger(dropper);
    }

    await expect(sqliteInitialSchemaMigration.shouldRun()).resolves.toBe(false);
    await sqliteInitialSchemaMigration.run();
    for (const [table] of RETIRED) expect(tables()).not.toContain(table);
  });

  it('still recreates a table that is missing for any other reason', async () => {
    await sqliteInitialSchemaMigration.run();
    db.exec('DROP TABLE "files"; DROP TABLE "chats"');
    recordInLedger('drop-files-table-v1');

    await expect(sqliteInitialSchemaMigration.shouldRun()).resolves.toBe(true);
    await sqliteInitialSchemaMigration.run();

    expect(tables()).toContain('chats');
    expect(tables()).not.toContain('files');
  });
});

// A data repair from 2.10 that answers yes whenever it is unrecorded.
describe('fix-chat-updated-at-timestamps-v2', () => {
  beforeEach(() => {
    db.exec(`CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "createdAt" TEXT, "updatedAt" TEXT, "lastMessageAt" TEXT);
             CREATE TABLE "chat_messages" ("id" TEXT PRIMARY KEY, "chatId" TEXT, "type" TEXT, "createdAt" TEXT);
             INSERT INTO "chats" VALUES ('c1', '2026-01-01', '2026-03-03', '2026-02-02');
             INSERT INTO "chat_messages" VALUES ('m1', 'c1', 'message', '2026-02-02')`);
  });
  const updatedAt = (): string => (db.prepare(`SELECT "updatedAt" AS v FROM "chats"`).get() as { v: string }).v;

  it('resets a chat to its last message on a database that has not had the repair', async () => {
    await fixChatUpdatedAtTimestampsMigration.run();
    expect(updatedAt()).toBe('2026-02-02');
  });

  it('records itself and leaves the chats alone on a database already past it', async () => {
    recordInLedger('recompute-chat-last-message-at-v1');

    await expect(fixChatUpdatedAtTimestampsMigration.shouldRun()).resolves.toBe(true);
    await expect(fixChatUpdatedAtTimestampsMigration.run()).resolves.toMatchObject({ success: true, itemsAffected: 0 });

    expect(updatedAt()).toBe('2026-03-03');
  });
});

