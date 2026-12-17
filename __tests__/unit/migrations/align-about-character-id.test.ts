/**
 * The two `align-about-character-id` repair passes stand down once the data
 * they read is gone (#727): `characters.aliases`, dropped by the 4.6 vault
 * cutover. Before, each either failed on "no such column: aliases" at every
 * start, or, with the column re-added empty, re-attributed memories that
 * current code had attributed correctly.
 *
 * Guards: migrations/lib/about-character-gate.ts and the two passes.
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
  };
});

import type { Migration } from '../../../migrations/types';
import { alignAboutCharacterIdMigration } from '../../../migrations/scripts/align-about-character-id';
import { alignAboutCharacterIdV2Migration } from '../../../migrations/scripts/align-about-character-id-v2';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const PASSES: Array<[string, Migration]> = [
  ['v1', alignAboutCharacterIdMigration],
  ['v2', alignAboutCharacterIdV2Migration],
];

let db: any;

/** A memory each pass would act on: held by one character, about another who is never named. */
function seedQualifyingMemory(): void {
  db.exec(`
    CREATE TABLE "memories" (
      "id" TEXT PRIMARY KEY, "characterId" TEXT, "aboutCharacterId" TEXT,
      "content" TEXT, "summary" TEXT, "updatedAt" TEXT
    );
  `);
  db.prepare(
    'INSERT INTO memories (id, characterId, aboutCharacterId, content, summary) VALUES (?, ?, ?, ?, ?)',
  ).run('m1', 'holder', 'other', 'Ines keeps the ledger in the top drawer.', 'Ines and the ledger');
}

function seedCharacters(withAliases: boolean): void {
  db.exec(
    `CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "name" TEXT, ${withAliases ? '"aliases" TEXT, ' : ''}"controlledBy" TEXT)`,
  );
  const cols = withAliases ? '(id, name, aliases, controlledBy)' : '(id, name, controlledBy)';
  const values = withAliases ? '(?, ?, ?, ?)' : '(?, ?, ?)';
  const insert = db.prepare(`INSERT INTO characters ${cols} VALUES ${values}`);
  if (withAliases) {
    insert.run('holder', 'Ines', '[]', 'llm');
    insert.run('other', 'Bartholomew', '[]', 'llm');
  } else {
    insert.run('holder', 'Ines', 'llm');
    insert.run('other', 'Bartholomew', 'llm');
  }
}

function recordCutover(): void {
  db.exec('CREATE TABLE "migrations_state" ("id" TEXT PRIMARY KEY)');
  db.prepare('INSERT INTO migrations_state (id) VALUES (?)').run('cutover-characters-to-vault-v1');
}

function aboutOf(id: string): string | null {
  return (db.prepare('SELECT aboutCharacterId FROM memories WHERE id = ?').get(id) as { aboutCharacterId: string | null })
    .aboutCharacterId;
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
});

describe.each(PASSES)('align-about-character-id %s', (_label, migration) => {
  it('still runs on a pre-cutover database that has the aliases column', async () => {
    seedQualifyingMemory();
    seedCharacters(true);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();
    expect(result.success).toBe(true);
  });

  it('stands down on the current characters schema, which has no aliases column (#727)', async () => {
    seedQualifyingMemory();
    seedCharacters(false);

    await expect(migration.shouldRun()).resolves.toBe(false);
    expect(aboutOf('m1')).toBe('other');
  });

  it('stands down once the vault cutover is recorded, even with the column re-added empty (#727)', async () => {
    seedQualifyingMemory();
    seedCharacters(true);
    recordCutover();

    await expect(migration.shouldRun()).resolves.toBe(false);
    expect(aboutOf('m1')).toBe('other');
  });
});
