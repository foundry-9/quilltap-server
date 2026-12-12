/**
 * @jest-environment node
 *
 * convert-held-avatar-jobs-to-held-status-v1 (#598) — an avatar refresh held
 * for its chat's next turn used to be a PENDING row scheduled at the year-9999
 * sentinel with `payload.awaitingTurn` true. The pass gives those rows the
 * HELD status and their `createdAt` as `scheduledAt`, against a real SQLite
 * database, and leaves every other row as it was.
 *
 * Guards: migrations/scripts/convert-held-avatar-jobs-to-held-status-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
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

import { convertHeldAvatarJobsToHeldStatusMigration as migration } from '../../../migrations/scripts/convert-held-avatar-jobs-to-held-status-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify, humanize } from '@/lib/startup/prettify';

const { reportProgress } = jest.requireMock('../../../migrations/lib/progress') as { reportProgress: jest.Mock };

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const SENTINEL = '9999-12-31T23:59:59.999Z';

let db: any;

type Row = {
  id: string;
  type?: string;
  status: string;
  payload: string;
  scheduledAt: string;
  createdAt: string;
  updatedAt?: string;
};

function insert(row: Row): void {
  db.prepare(
    `INSERT INTO "background_jobs" ("id","userId","type","status","payload","priority","attempts","maxAttempts","scheduledAt","createdAt","updatedAt")
     VALUES (?,?,?,?,?,400,0,3,?,?,?)`,
  ).run(
    row.id,
    'ffffffff-ffff-ffff-ffff-ffffffffffff',
    row.type ?? 'CHARACTER_AVATAR_GENERATION',
    row.status,
    row.payload,
    row.scheduledAt,
    row.createdAt,
    row.updatedAt ?? row.createdAt,
  );
}

const heldPayload = (characterId: string) =>
  JSON.stringify({ chatId: 'chat-tea-room', characterId, imageProfileId: 'profile-1', awaitingTurn: true });

/** The shapes a pre-#598 instance may hold. */
function seed(): void {
  // The old held shape: converted.
  insert({ id: 'held-1', status: 'PENDING', payload: heldPayload('char-wilhelmina'), scheduledAt: SENTINEL, createdAt: '2026-11-01T10:00:00.000Z' });
  insert({ id: 'held-2', status: 'PENDING', payload: heldPayload('char-barnaby'), scheduledAt: SENTINEL, createdAt: '2026-11-02T11:30:00.000Z' });
  // Released (scheduled now-ish): an ordinary pending job, left alone.
  insert({ id: 'released', status: 'PENDING', payload: heldPayload('char-hortense'), scheduledAt: '2026-11-03T09:00:00.000Z', createdAt: '2026-11-03T08:00:00.000Z' });
  // A manual regenerate: no awaitingTurn.
  insert({ id: 'manual', status: 'PENDING', payload: JSON.stringify({ chatId: 'chat-tea-room', characterId: 'char-wilhelmina', force: true }), scheduledAt: '2026-11-03T09:00:00.000Z', createdAt: '2026-11-03T09:00:00.000Z' });
  // Far future but not held (no flag, or the flag false).
  insert({ id: 'future-unflagged', type: 'TITLE_UPDATE', status: 'PENDING', payload: JSON.stringify({ chatId: 'chat-tea-room' }), scheduledAt: SENTINEL, createdAt: '2026-11-04T00:00:00.000Z' });
  insert({ id: 'future-false', status: 'PENDING', payload: JSON.stringify({ chatId: 'chat-tea-room', characterId: 'x', awaitingTurn: false }), scheduledAt: SENTINEL, createdAt: '2026-11-04T00:00:00.000Z' });
  // The old shape but already finished or cancelled: not pending, left alone.
  insert({ id: 'cancelled', status: 'DEAD', payload: heldPayload('char-wilhelmina'), scheduledAt: SENTINEL, createdAt: '2026-11-05T00:00:00.000Z' });
  insert({ id: 'paused', status: 'PAUSED', payload: heldPayload('char-wilhelmina'), scheduledAt: SENTINEL, createdAt: '2026-11-05T00:00:00.000Z' });
  // A payload that is not JSON must neither match nor make the query throw.
  insert({ id: 'garbled', status: 'PENDING', payload: 'not json', scheduledAt: SENTINEL, createdAt: '2026-11-06T00:00:00.000Z' });
}

const all = (): Record<string, Row> =>
  Object.fromEntries(
    db.prepare('SELECT "id","type","status","payload","scheduledAt","createdAt","updatedAt" FROM "background_jobs"').all()
      .map((r: Row) => [r.id, r]),
  );

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE "background_jobs" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "type" TEXT NOT NULL,
      "status" TEXT DEFAULT 'PENDING',
      "payload" TEXT DEFAULT '{}',
      "priority" INTEGER DEFAULT 0,
      "attempts" INTEGER DEFAULT 0,
      "maxAttempts" INTEGER DEFAULT 3,
      "lastError" TEXT,
      "scheduledAt" TEXT NOT NULL,
      "startedAt" TEXT,
      "completedAt" TEXT,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
  `);
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('convert-held-avatar-jobs-to-held-status-v1', () => {
  it('is registered, introduced in 4.17.0 and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(migration.id).toBe('convert-held-avatar-jobs-to-held-status-v1');
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('runs when a row is held the old way', async () => {
    seed();
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('converts the old held shape to HELD, scheduled at its createdAt, and reports progress', async () => {
    seed();
    const before = all();

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 2 });
    const after = all();
    for (const id of ['held-1', 'held-2']) {
      expect(after[id].status).toBe('HELD');
      expect(after[id].scheduledAt).toBe(before[id].createdAt);
      expect(after[id].createdAt).toBe(before[id].createdAt);
      expect(after[id].payload).toBe(before[id].payload);
      expect(after[id].updatedAt! > before[id].updatedAt!).toBe(true);
    }
    expect(reportProgress).toHaveBeenLastCalledWith(2, 2, 'held jobs');
  });

  it('leaves every other row exactly as it was', async () => {
    seed();
    const before = all();

    await migration.run();

    const after = all();
    for (const id of Object.keys(before).filter((id) => id !== 'held-1' && id !== 'held-2')) {
      expect(after[id]).toEqual(before[id]);
    }
  });

  it('has nothing to do once it has run, and a second run changes nothing', async () => {
    seed();
    await migration.run();
    const once = all();

    await expect(migration.shouldRun()).resolves.toBe(false);
    const again = await migration.run();
    expect(again).toMatchObject({ success: true, itemsAffected: 0 });
    expect(all()).toEqual(once);
  });

  it('does not run on a database with no row held the old way', async () => {
    insert({ id: 'manual', status: 'PENDING', payload: JSON.stringify({ chatId: 'c', characterId: 'x' }), scheduledAt: '2026-11-03T09:00:00.000Z', createdAt: '2026-11-03T09:00:00.000Z' });
    insert({ id: 'garbled', status: 'PENDING', payload: 'not json', scheduledAt: SENTINEL, createdAt: '2026-11-06T00:00:00.000Z' });
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run without a background_jobs table', async () => {
    db.exec('DROP TABLE "background_jobs"');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
