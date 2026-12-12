/**
 * @jest-environment node
 *
 * drop-users-auth-columns-v1 — drops the six authentication columns that
 * `remove-auth-tables-v1` (2.8.0) left on `users`, against a real SQLite
 * database built from the initial schema's own `users` DDL. Each column that
 * exists is dropped, with a progress report per column; the identity columns,
 * the row and the indexes survive; a database with none of them has nothing
 * to do, and one that has only some loses just those.
 *
 * Guards: migrations/scripts/drop-users-auth-columns-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  const columns = (table: string) =>
    db().prepare(`SELECT name FROM pragma_table_info(?)`).all(table).map((c: { name: string }) => c.name);
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) => !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
    sqliteColumnExists: jest.fn((table: string, column: string) => columns(table).includes(column)),
  };
});

import {
  dropUsersAuthColumnsMigration as migration,
  RETIRED_USERS_AUTH_COLUMNS,
} from '../../../migrations/scripts/drop-users-auth-columns-v1';
import { migrations } from '../../../migrations/scripts';
import { SQLITE_TABLES } from '../../../migrations/scripts/sqlite-initial-schema';
import { prettify, humanize } from '@/lib/startup/prettify';

const { reportProgress } = jest.requireMock('../../../migrations/lib/progress') as { reportProgress: jest.Mock };

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

const columns = (): string[] =>
  db.prepare(`SELECT name FROM pragma_table_info('users')`).all().map((c: { name: string }) => c.name);

const indexes = (): string[] =>
  db
    .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='users' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all()
    .map((r: { name: string }) => r.name);

/** The `users` table exactly as `sqlite-initial-schema-v1` creates it. */
function createInitialUsersTable() {
  const users = SQLITE_TABLES.find((t) => t.name === 'users')!;
  db.exec(users.sql);
  for (const sql of users.indexes) db.exec(sql);
}

function seed() {
  db.prepare(
    `INSERT INTO "users" ("id","username","email","name","image","emailVerified","passwordHash","totp","backupCodes","totpAttempts","trustedDevices","createdAt","updatedAt")
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    'ffffffff-ffff-ffff-ffff-ffffffffffff', 'localUser', 'user@localhost.localdomain', 'Local User', null,
    null, null, null, null, null, '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('drop-users-auth-columns-v1', () => {
  it('is registered, introduced in 4.17.0 and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(migration.id).toBe('drop-users-auth-columns-v1');
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('names exactly the authentication columns the initial schema creates', () => {
    createInitialUsersTable();
    expect(RETIRED_USERS_AUTH_COLUMNS).toEqual(
      ['emailVerified', 'passwordHash', 'totp', 'backupCodes', 'totpAttempts', 'trustedDevices'],
    );
    for (const column of RETIRED_USERS_AUTH_COLUMNS) expect(columns()).toContain(column);
  });

  it('runs when any of the columns exists', async () => {
    createInitialUsersTable();
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('drops all six, reports progress per column, and keeps the rest of the table', async () => {
    createInitialUsersTable();
    seed();
    const indexesBefore = indexes();

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 6 });
    expect(columns()).toEqual(['id', 'username', 'email', 'name', 'image', 'createdAt', 'updatedAt']);
    expect(db.prepare('SELECT * FROM "users"').all()).toEqual([
      {
        id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', username: 'localUser', email: 'user@localhost.localdomain',
        name: 'Local User', image: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    expect(indexes()).toEqual(indexesBefore);
    expect(reportProgress).toHaveBeenCalledTimes(6);
    expect(reportProgress).toHaveBeenLastCalledWith(6, 6, 'columns');
  });

  it('drops only the columns that are there', async () => {
    createInitialUsersTable();
    db.exec('ALTER TABLE "users" DROP COLUMN "totp"; ALTER TABLE "users" DROP COLUMN "trustedDevices";');

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 4 });
    expect(result.message).toContain('emailVerified, passwordHash, backupCodes, totpAttempts');
    for (const column of RETIRED_USERS_AUTH_COLUMNS) expect(columns()).not.toContain(column);
  });

  it('has nothing to do once it has run', async () => {
    createInitialUsersTable();
    await migration.run();
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run on a database without the columns', async () => {
    db.exec(`CREATE TABLE "users" ("id" TEXT PRIMARY KEY, "username" TEXT NOT NULL, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL)`);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run without a users table', async () => {
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
