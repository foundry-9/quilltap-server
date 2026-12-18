/**
 * `group_character_members` gets its two indexes from the repository.
 *
 * `create-group-join-tables-v1` creates the table with a `characterId` index
 * and a UNIQUE `(groupId, characterId)` index, but stands down when both
 * group tables already exist. On an upgrade from before 4.7 the cutovers
 * ensure every mount-index table before that migration is asked, so the
 * repository made the table, from generated DDL that carries neither index,
 * and the migration never ran: duplicate memberships were possible. The
 * repository now guarantees both on first table access.
 *
 * Real SQLite. Guards: lib/database/repositories/group-character-members.repository.ts
 */

import path from 'path';
import { logger } from '@/lib/logger';
import { GroupCharacterMembersRepository } from '@/lib/database/repositories/group-character-members.repository';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const TABLE = 'group_character_members';
const UNIQUE_INDEX = 'idx_group_character_members_group_char';
const CHARACTER_INDEX = 'idx_group_character_members_characterId';

let db: any;

const indexNames = (): string[] =>
  (db.prepare(`PRAGMA index_list("${TABLE}")`).all() as Array<{ name: string }>).map((i) => i.name);

const isUnique = (name: string): boolean =>
  (db.prepare(`PRAGMA index_list("${TABLE}")`).all() as Array<{ name: string; unique: number }>).some(
    (i) => i.name === name && i.unique === 1,
  );

function insert(id: string, groupId: string, characterId: string, createdAt: string): void {
  db.prepare(
    `INSERT INTO "${TABLE}" (id, groupId, characterId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`,
  ).run(id, groupId, characterId, createdAt, createdAt);
}

/** First table access: the generated DDL, then the repository's own. */
const touch = () => new GroupCharacterMembersRepository().findByCharacterId('nobody');

beforeEach(() => {
  for (const level of ['warn', 'debug', 'info', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => {});
  }
  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;
});

afterEach(() => {
  jest.restoreAllMocks();
  db.close();
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('GroupCharacterMembersRepository indexes', () => {
  it('creates both indexes on a mount index that has no such table', async () => {
    await touch();

    expect(indexNames()).toEqual(expect.arrayContaining([UNIQUE_INDEX, CHARACTER_INDEX]));
    expect(isUnique(UNIQUE_INDEX)).toBe(true);
    expect(() => {
      insert('m1', 'g1', 'c1', '2026-01-01');
      insert('m2', 'g1', 'c1', '2026-01-02');
    }).toThrow(/UNIQUE/);
  });

  it('reports a sound structure after creating them, as the cutover helper asks', async () => {
    await expect(new GroupCharacterMembersRepository().verifyStructure()).resolves.toBeNull();
    expect(indexNames()).toEqual(expect.arrayContaining([UNIQUE_INDEX, CHARACTER_INDEX]));
  });

  it('adds them to a table made without them, keeping the earliest of each duplicate membership', async () => {
    db.exec(`CREATE TABLE "${TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL, "groupId" TEXT NOT NULL, "characterId" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL)`);
    insert('later', 'g1', 'c1', '2026-01-02');
    insert('first', 'g1', 'c1', '2026-01-01');
    insert('other-group', 'g2', 'c1', '2026-01-03');
    insert('other-character', 'g1', 'c2', '2026-01-03');

    await touch();

    const ids = (db.prepare(`SELECT id FROM "${TABLE}" ORDER BY id`).all() as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toEqual(['first', 'other-character', 'other-group']);
    expect(isUnique(UNIQUE_INDEX)).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('duplicate group memberships'), expect.objectContaining({ removed: 1 }));
  });

  it('leaves a table the migration made, with its indexes, as it is', async () => {
    db.exec(`CREATE TABLE "${TABLE}" (
      "id" TEXT PRIMARY KEY, "groupId" TEXT NOT NULL, "characterId" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL)`);
    db.exec(`CREATE INDEX "${CHARACTER_INDEX}" ON "${TABLE}" ("characterId")`);
    db.exec(`CREATE UNIQUE INDEX "${UNIQUE_INDEX}" ON "${TABLE}" ("groupId", "characterId")`);
    insert('m1', 'g1', 'c1', '2026-01-01');

    await touch();

    // (The generated DDL adds its own default createdAt index; that is not this test's.)
    expect(indexNames()).toEqual(expect.arrayContaining([UNIQUE_INDEX, CHARACTER_INDEX]));
    expect(db.prepare(`SELECT COUNT(*) AS n FROM "${TABLE}"`).get()).toEqual({ n: 1 });
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
