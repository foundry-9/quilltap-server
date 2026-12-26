/**
 * add-annotation-participant-id-v1 (#1017): annotations record the seat that
 * wrote them and are keyed by it. The seat is filled in only where one
 * character alone can have written the note; every row is kept.
 *
 * Guards: migrations/scripts/add-annotation-participant-id-v1.ts, migrations/lib/annotation-seats.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));
jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const db = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(db),
    sqliteTableExists: jest.fn((name: string) => actual.tableExists(db(), name)),
    addColumnIfMissing: jest.fn((table: string, column: string, ddl: string) => {
      if (actual.columnExists(db(), table, column)) return false;
      db().exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${ddl}`);
      return true;
    }),
  };
});

import {
  addAnnotationParticipantIdMigration as migration,
  FROZEN_ANNOTATIONS_TABLE,
} from '../../../migrations/scripts/add-annotation-participant-id-v1';
import { reportProgress } from '../../../migrations/lib/progress';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const SNAPSHOT = require('../../../migrations/bootstrap/current-schema.generated.json');
const TABLE = 'conversation_annotations';

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';

let db: any;

/** The table as sqlite-initial-schema-v1 (with the foreign key) or create-conversation-tables-v1 (without) made it. */
function createOldTable(foreignKey: boolean): void {
  db.exec(`CREATE TABLE "${TABLE}" (
      "id" TEXT PRIMARY KEY,
      "chatId" TEXT NOT NULL,
      "messageIndex" INTEGER NOT NULL,
      "sourceMessageId" TEXT,
      "characterName" TEXT NOT NULL,
      "content" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL,
      UNIQUE("chatId", "messageIndex", "characterName")${foreignKey ? ',\n      FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE' : ''}
    )`);
  db.exec(`CREATE INDEX "idx_conversation_annotations_chatId" ON "${TABLE}" ("chatId")`);
}

const seat = (id: string, characterId: string, createdAt: string | null = T1, status = 'active') => ({ id, characterId, createdAt, status });
const chat = (id: string, participants: unknown) =>
  db.prepare('INSERT INTO "chats" VALUES (?, ?)').run(id, typeof participants === 'string' ? participants : JSON.stringify(participants));
const note = (id: string, chatId: string, characterName: string, createdAt = T2, messageIndex = 0) =>
  db.prepare(`INSERT INTO "${TABLE}" ("id", "chatId", "messageIndex", "characterName", "content", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, chatId, messageIndex, characterName, `Note ${id}.`, createdAt, createdAt);
const seats = () => Object.fromEntries(
  db.prepare(`SELECT "id", "participantId" FROM "${TABLE}" ORDER BY "id"`).all().map((r: any) => [r.id, r.participantId]));
const objects = () => Object.fromEntries(
  db.prepare(`SELECT name, sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL`).all(TABLE).map((o: any) => [o.name, o.sql]));

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "participants" TEXT)');
  (global as Record<string, unknown>).__testMainDb = db;
});
afterEach(() => db.close());

describe('add-annotation-participant-id-v1', () => {
  it('freezes the statements a new instance has', () => {
    const snapshot = SNAPSHOT.databases.main.objects.filter((o: any) => o.table === TABLE).map((o: any) => o.sql);
    expect([FROZEN_ANNOTATIONS_TABLE.createTable, ...FROZEN_ANNOTATIONS_TABLE.indexes].sort()).toEqual(snapshot.sort());
  });

  it.each([true, false])('replaces the key and keeps every row (foreign key before: %s)', async (foreignKey) => {
    createOldTable(foreignKey);
    chat('c', [seat('s1', 'k1'), seat('s2', 'k2')]);
    note('a', 'c', 'Tobias Wren');
    note('b', 'c', 'Philomena');

    await expect(migration.shouldRun()).resolves.toBe(true);
    await expect(migration.run()).resolves.toMatchObject({ success: true, itemsAffected: 2 });

    expect(Object.values(objects()).sort()).toEqual([FROZEN_ANNOTATIONS_TABLE.createTable, ...FROZEN_ANNOTATIONS_TABLE.indexes].sort());
    expect(db.prepare(`SELECT * FROM "${TABLE}" WHERE "id" = 'a'`).get()).toEqual({
      id: 'a', chatId: 'c', messageIndex: 0, sourceMessageId: null, participantId: null,
      characterName: 'Tobias Wren', content: 'Note a.', createdAt: T2, updatedAt: T2,
    });
    expect(reportProgress).toHaveBeenCalledWith(1, 1, 'chats');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    await expect(migration.shouldRun()).resolves.toBe(false);

    // Two seats may now share a name; a seat, and a name with no seat, may not have two.
    const insert = (id: string, participantId: string | null) => db.prepare(
      `INSERT INTO "${TABLE}" VALUES (?, 'c', 0, NULL, ?, 'Tobias Wren', 'x', '${T3}', '${T3}')`).run(id, participantId);
    insert('x', 's1');
    insert('y', 's2');
    expect(() => insert('z', 's2')).toThrow(/UNIQUE/);
    expect(() => insert('z', null)).toThrow(/UNIQUE/);
  });

  it('fills in the seat only where one character alone can have written the note', async () => {
    createOldTable(true);
    chat('solo', [seat('s1', 'k1')]);
    note('01-solo', 'solo', 'Tobias Wren');
    note('02-renamed-since', 'solo', 'An Older Name', T2, 1);
    note('03-no-seat', 'solo', 'Unknown', T2, 2);
    note('04-before-any-seat', 'solo', 'Tobias Wren', '2025-01-01T00:00:00.000Z', 3);
    note('05-two-on-one', 'solo', 'Tobias Wren', T2, 4);
    note('06-two-on-one', 'solo', 'Count Orlov', T2, 4);
    chat('joined', [seat('s1', 'k1'), seat('s2', 'k2', T3)]);
    note('07-before-the-second', 'joined', 'Tobias Wren', T2);
    note('08-after-the-second', 'joined', 'Tobias Wren', T3, 1);
    // A distinct name proves nothing: the other may have been renamed since.
    chat('pair', [seat('s1', 'k1'), seat('s2', 'k2', T1, 'removed')]);
    note('09-other-had-left', 'pair', 'Tobias Wren');
    chat('undated', [seat('s1', 'k1'), seat('s2', 'k2', null)]);
    note('10-undated', 'undated', 'Tobias Wren');
    chat('twice', [seat('s1', 'k1'), seat('s2', 'k1')]);
    note('11-one-character-twice', 'twice', 'Tobias Wren');
    chat('broken', '{not json');
    note('12-broken', 'broken', 'Tobias Wren');

    await expect(migration.run()).resolves.toMatchObject({ success: true });

    expect(seats()).toEqual({
      '01-solo': 's1', '02-renamed-since': 's1', '03-no-seat': null, '04-before-any-seat': null,
      '05-two-on-one': null, '06-two-on-one': null, '07-before-the-second': 's1', '08-after-the-second': null,
      '09-other-had-left': null, '10-undated': null, '11-one-character-twice': 's1', '12-broken': null,
    });
    // The note itself did not change.
    expect(db.prepare(`SELECT COUNT(*) AS n FROM "${TABLE}" WHERE "updatedAt" <> "createdAt"`).get()).toEqual({ n: 0 });
  });

  it('takes up a run that stopped before the rebuild', async () => {
    createOldTable(true);
    db.exec(`ALTER TABLE "${TABLE}" ADD COLUMN "participantId" TEXT`);
    chat('c', [seat('s1', 'k1')]);
    note('a', 'c', 'Tobias Wren');
    await expect(migration.shouldRun()).resolves.toBe(true);
    await expect(migration.run()).resolves.toMatchObject({ success: true });
    expect(seats()).toEqual({ a: 's1' });
  });

  it('has nothing to do without the table, and leaves one it does not know alone', async () => {
    await expect(migration.shouldRun()).resolves.toBe(false);
    createOldTable(true);
    db.exec(`ALTER TABLE "${TABLE}" ADD COLUMN "mood" TEXT`);
    chat('c', [seat('s1', 'k1')]);
    note('a', 'c', 'Tobias Wren');
    await expect(migration.run()).resolves.toMatchObject({ success: false, error: expect.stringContaining('mood') });
    expect(seats()).toEqual({ a: 's1' });
  });
});
