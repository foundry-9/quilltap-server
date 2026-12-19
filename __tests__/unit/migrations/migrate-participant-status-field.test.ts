/**
 * migrate-participant-status-field-v1 (#737), against a real database: the
 * gate looks at every participant of every chat, not at the first
 * participant of one arbitrary chat.
 *
 * Guards: migrations/scripts/migrate-participant-status-field.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
  sqliteTableExists: jest.fn(() => true),
  getSQLiteDatabase: jest.fn(() => (global as Record<string, unknown>).__testMainDb),
}));

import { migrateParticipantStatusFieldMigration as migration } from '../../../migrations/scripts/migrate-participant-status-field';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

function addChat(id: string, participants: string | null): void {
  db.prepare('INSERT INTO chats (id, participants) VALUES (?, ?)').run(id, participants);
}

function participantsOf(id: string): Array<Record<string, unknown>> {
  return JSON.parse((db.prepare('SELECT participants FROM chats WHERE id = ?').get(id) as { participants: string }).participants);
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "participants" TEXT)');
});

afterEach(() => {
  db.close();
});

describe('migrate-participant-status-field-v1', () => {
  it('is labelled with the release that first shipped it (#759)', () => {
    expect(migration.introducedInVersion).toBe('3.3.0');
  });

  it('runs when a later chat has a participant with no status, whatever the first chat holds', async () => {
    addChat('a-empty', '[]');
    addChat('b-null', null);
    addChat('c-broken', '{not json');
    addChat('d-converted', JSON.stringify([{ id: 'p0', status: 'active', isActive: true }]));
    addChat('e-legacy', JSON.stringify([
      { id: 'p1', status: 'active', isActive: true },
      { id: 'p2', isActive: false },
      { id: 'p3', isActive: false, removedAt: '2026-01-05T00:00:00.000Z' },
      { id: 'p4' },
    ]));

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(participantsOf('e-legacy').map((p) => [p.id, p.status, p.isActive])).toEqual([
      ['p1', 'active', true],
      ['p2', 'absent', false],
      ['p3', 'removed', false],
      ['p4', 'active', true],
    ]);
    expect(participantsOf('d-converted')).toEqual([{ id: 'p0', status: 'active', isActive: true }]);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('has nothing to do when every participant has a status', async () => {
    addChat('a', JSON.stringify([{ id: 'p1', status: 'silent', isActive: true }]));
    addChat('b', '[]');
    addChat('c', '"a string, not a list"');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
