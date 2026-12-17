/**
 * Add-column migrations whose column a later migration drops (#746).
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
];

let db: any;

function recordInLedger(id: string): void {
  db.exec('CREATE TABLE IF NOT EXISTS "migrations_state" ("id" TEXT PRIMARY KEY)');
  db.prepare('INSERT INTO migrations_state (id) VALUES (?)').run(id);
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
