/**
 * The ledgers' restore upsert against a real SQLite connection: the SET list
 * comes from the column list (so a restore rewrites every column the INSERT
 * names, bar `id` and any kept owner keys), a failing row is skipped and
 * counted out, and a held letter is restored whole.
 */

import path from 'path';
import { ledgerUpsertSql, upsertLedgerRows } from '@/lib/database/repositories/ledger-upsert';
import { HeldMailRepository } from '@/lib/database/repositories/held-mail.repository';
import {
  HELD_MAIL_COLUMNS,
  HELD_MAIL_DDL,
  HELD_MAIL_INSERT_SQL,
} from '@/lib/database/backends/sqlite/held-mail-ddl';
import { logger } from '@/lib/logger';

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}));

const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock };

// Real binding by absolute root path — a bare require resolves to the mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

interface Row {
  id: string;
  owner: string;
  label: string;
  note: string | null;
}

const ROW_COLUMNS = ['id', 'owner', 'label', 'note'] as const;
const ROW_INSERT_SQL = 'INSERT INTO "rows" ("id", "owner", "label", "note") VALUES (?, ?, ?, ?)';
const rowParams = (row: Row) => [row.id, row.owner, row.label, row.note];

const spec = (keepOnConflict?: readonly string[]) => ({
  insertSql: ROW_INSERT_SQL,
  columns: ROW_COLUMNS,
  keepOnConflict,
  params: rowParams,
  module: 'test-ledger',
  skippedMessage: 'Skipped a test row that could not be written',
  upsertedMessage: 'Upserted test rows',
  describe: (row: Row) => ({ owner: row.owner }),
});

describe('ledgerUpsertSql', () => {
  it('updates every column but id on conflict', () => {
    expect(ledgerUpsertSql(ROW_INSERT_SQL, ROW_COLUMNS)).toBe(
      `${ROW_INSERT_SQL} ON CONFLICT ("id") DO UPDATE SET "owner" = excluded."owner", "label" = excluded."label", "note" = excluded."note"`,
    );
  });

  it('leaves the kept columns out of the SET list', () => {
    expect(ledgerUpsertSql(ROW_INSERT_SQL, ROW_COLUMNS, ['owner'])).toBe(
      `${ROW_INSERT_SQL} ON CONFLICT ("id") DO UPDATE SET "label" = excluded."label", "note" = excluded."note"`,
    );
  });

  it('sets every held-mail column a restore carries, not a hand-kept subset', () => {
    const sql = ledgerUpsertSql(HELD_MAIL_INSERT_SQL, HELD_MAIL_COLUMNS);
    for (const column of HELD_MAIL_COLUMNS.filter((c) => c !== 'id')) {
      expect(sql).toContain(`"${column}" = excluded."${column}"`);
    }
  });
});

describe('upsertLedgerRows', () => {
  let db: any;

  beforeEach(() => {
    jest.clearAllMocks();
    db = new Database(':memory:');
    db.exec('CREATE TABLE "rows" ("id" TEXT PRIMARY KEY, "owner" TEXT NOT NULL, "label" TEXT NOT NULL, "note" TEXT)');
    for (const statement of HELD_MAIL_DDL) db.exec(statement);
    rawQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      const stmt = db.prepare(sql);
      return stmt.reader ? stmt.all(...params) : stmt.run(...params);
    });
  });

  afterEach(() => {
    db.close();
  });

  it('inserts new rows and overwrites an existing id, keeping the kept columns', async () => {
    db.prepare(ROW_INSERT_SQL).run('r1', 'owner-a', 'old', 'old note');

    const written = await upsertLedgerRows(spec(['owner']), [
      { id: 'r1', owner: 'owner-b', label: 'new', note: null },
      { id: 'r2', owner: 'owner-c', label: 'fresh', note: 'n' },
    ]);

    expect(written).toBe(2);
    expect(db.prepare('SELECT * FROM "rows" ORDER BY "id"').all()).toEqual([
      { id: 'r1', owner: 'owner-a', label: 'new', note: null },
      { id: 'r2', owner: 'owner-c', label: 'fresh', note: 'n' },
    ]);
    expect(logger.debug).toHaveBeenCalledWith('Upserted test rows', { module: 'test-ledger', requested: 2, written: 2 });
  });

  it('skips a row that fails, logs it, and writes the rest', async () => {
    const written = await upsertLedgerRows(spec(), [
      { id: 'bad', owner: 'owner-a', label: null as unknown as string, note: null },
      { id: 'good', owner: 'owner-a', label: 'ok', note: null },
    ]);

    expect(written).toBe(1);
    expect(db.prepare('SELECT "id" FROM "rows"').all()).toEqual([{ id: 'good' }]);
    expect(logger.warn).toHaveBeenCalledWith('Skipped a test row that could not be written', expect.objectContaining({
      module: 'test-ledger',
      id: 'bad',
      owner: 'owner-a',
      error: expect.stringMatching(/NOT NULL/),
    }));
  });

  it('rethrows a failure the caller aborts on, and still skips the others', async () => {
    const rows = [
      { id: 'bad', owner: 'owner-a', label: null as unknown as string, note: null },
      { id: 'good', owner: 'owner-a', label: 'ok', note: null },
    ];
    await expect(upsertLedgerRows(spec(), rows, { abortOn: () => true })).rejects.toThrow(/NOT NULL/);
    expect(db.prepare('SELECT "id" FROM "rows"').all()).toEqual([]);
    expect(await upsertLedgerRows(spec(), rows, { abortOn: () => false })).toBe(1);
  });

  it('writes nothing for no rows', async () => {
    expect(await upsertLedgerRows(spec(), [])).toBe(0);
    expect(rawQuery).not.toHaveBeenCalled();
  });

  it('restores every held-mail column over an existing letter', async () => {
    const repo = new HeldMailRepository();
    const letter = {
      id: '44444444-4444-4444-8444-444444444444',
      disguiseId: 'd1',
      disguiseName: 'The Count',
      fromName: 'Aunt Agatha',
      fromPostalId: 'p1',
      sentAt: '2026-01-01T00:00:00.000Z',
      body: 'first',
      inReplyTo: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    await repo.addHeld(letter);

    const restored = { ...letter, disguiseName: 'The Countess', fromName: 'Aunt Dahlia', body: 'second', inReplyTo: 'x' };
    expect(await repo.upsertRows([restored])).toBe(1);

    expect(await repo.readEvery()).toEqual({ rows: [restored], skipped: [] });
  });
});
