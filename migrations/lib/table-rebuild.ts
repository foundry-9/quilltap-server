/**
 * Rebuilding a table to a frozen statement
 *
 * SQLite cannot change a column's declared type, NOT NULL or default in
 * place, so a migration that brings an old table to the statement a new
 * instance has rebuilds it, in one transaction per table: the old table is
 * renamed aside, the table is created again under the frozen statement, the
 * rows are copied by the columns both have, the old table is dropped, and
 * the frozen indexes are made again. A failure rolls the whole table back to
 * the old one, which keeps working.
 *
 * What a table is judged by is what `scripts/compare-instance-schema.mjs`
 * compares: each column's declared type, NOT NULL, default and primary-key
 * position (`PRAGMA table_xinfo`), by name, with column order left out. A
 * table whose columns already match is never touched. One whose column SET
 * differs (a column the target lacks, or lacks one the target has) is a
 * different kind of drift and is left alone.
 *
 * The copy never decodes a value: `INSERT … SELECT` carries a BLOB (an
 * embedding, a compressed text column) byte for byte, whatever the new
 * column's affinity. Where the target adds NOT NULL to a column that has a
 * default, a NULL is filled with that default during the copy; where the
 * target adds NOT NULL without one and a row holds NULL, the table is left
 * alone. So is a table whose rows break a constraint the target adds (a
 * UNIQUE index over duplicates), and one a trigger or view names, which the
 * rename would leave pointing at the dropped table.
 *
 * The rename runs with `foreign_keys = OFF` and `legacy_alter_table = ON`, so
 * SQLite leaves other tables' REFERENCES clauses naming the table (they then
 * name the rebuilt one), the drop cascades nothing, and the copy keeps a row
 * whose parent is gone. Both pragmas are put back after each table.
 *
 * Used by `normalize-upgraded-schema-v1` (4.20).
 */

import fs from 'fs';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';

/** A table as a new instance has it: its statement and exactly its indexes, frozen from the schema snapshot. */
export interface FrozenTable {
  table: string;
  createTable: string;
  indexes: readonly string[];
}

interface XInfoRow {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
  hidden: number;
}

/** What a column is, as the schema comparison sees it. */
export interface ColumnShape {
  type: string;
  notnull: number;
  dflt: string | null;
  pk: number;
  hidden: number;
}

export type TableJudgement =
  | { verdict: 'absent' }
  | { verdict: 'matches' }
  | { verdict: 'other-columns'; extra: string[]; missing: string[] }
  | { verdict: 'differs'; changed: string[] };

export type RebuildOutcome =
  | { outcome: 'rebuilt'; rows: number; filled: Record<string, number>; orphanRows: number }
  | { outcome: 'left'; reason: string }
  | { outcome: 'no-room'; reason: string };

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function shapeOf(rows: XInfoRow[]): Map<string, ColumnShape> {
  return new Map(
    rows.map((c) => [
      c.name,
      { type: String(c.type).toUpperCase(), notnull: c.notnull, dflt: c.dflt_value, pk: c.pk, hidden: c.hidden },
    ]),
  );
}

function sameShape(a: ColumnShape, b: ColumnShape): boolean {
  return a.type === b.type && a.notnull === b.notnull && a.dflt === b.dflt && a.pk === b.pk && a.hidden === b.hidden;
}

export function describeShape(c: ColumnShape): string {
  return JSON.stringify([c.type, c.notnull, c.dflt, c.pk, c.hidden]);
}

const targetCache = new Map<string, { names: string[]; shape: Map<string, ColumnShape> }>();

/**
 * The frozen table's columns, in its own order, read by creating it in a
 * scratch in-memory database. The scratch database is made with the live
 * connection's own driver class, so a test's real driver is used in a test
 * and the server's in the server.
 */
export function targetColumns(
  db: DatabaseType,
  spec: FrozenTable,
): { names: string[]; shape: Map<string, ColumnShape> } {
  const cached = targetCache.get(spec.createTable);
  if (cached) return cached;
  const Driver = db.constructor as new (filename: string) => DatabaseType;
  const scratch = new Driver(':memory:');
  try {
    scratch.exec(spec.createTable);
    const rows = scratch.prepare(`PRAGMA table_xinfo(${quoteIdent(spec.table)})`).all() as XInfoRow[];
    const value = { names: rows.map((r) => r.name), shape: shapeOf(rows) };
    targetCache.set(spec.createTable, value);
    return value;
  } finally {
    scratch.close();
  }
}

function liveShape(db: DatabaseType, table: string): Map<string, ColumnShape> {
  return shapeOf(db.prepare(`PRAGMA table_xinfo(${quoteIdent(table)})`).all() as XInfoRow[]);
}

export function tableExistsOn(db: DatabaseType, table: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) !== undefined
  );
}

/** How the live table stands against the frozen one. Never throws on an absent table. */
export function judgeTable(db: DatabaseType, spec: FrozenTable): TableJudgement {
  if (!tableExistsOn(db, spec.table)) return { verdict: 'absent' };
  const target = targetColumns(db, spec).shape;
  const live = liveShape(db, spec.table);
  const extra = [...live.keys()].filter((n) => !target.has(n));
  const missing = [...target.keys()].filter((n) => !live.has(n));
  if (extra.length > 0 || missing.length > 0) return { verdict: 'other-columns', extra, missing };
  const changed = [...live.entries()]
    .filter(([name, shape]) => !sameShape(shape, target.get(name)!))
    .map(([name, shape]) => `${name} ${describeShape(shape)} (new: ${describeShape(target.get(name)!)})`);
  return changed.length > 0 ? { verdict: 'differs', changed } : { verdict: 'matches' };
}

/** A trigger or view whose statement names the table: the rename would leave it pointing at the dropped one. */
function dependentObjects(db: DatabaseType, table: string): string[] {
  const pattern = new RegExp(`(^|[^A-Za-z0-9_])["\`\\[]?${table}["\`\\]]?($|[^A-Za-z0-9_])`);
  return (
    db
      .prepare(`SELECT type, name, tbl_name AS tblName, sql FROM sqlite_master WHERE type IN ('trigger', 'view')`)
      .all() as Array<{ type: string; name: string; tblName: string; sql: string | null }>
  )
    .filter((o) => o.tblName === table || (o.sql !== null && pattern.test(o.sql)))
    .map((o) => `${o.type} ${o.name}`);
}

/**
 * Bytes free beside the database file, or null when that cannot be told (an
 * in-memory database, a filesystem that will not say).
 */
function freeBytesBeside(db: DatabaseType): number | null {
  const file = db.name;
  if (!file || file === ':memory:') return null;
  try {
    const stats = fs.statfsSync(path.dirname(file));
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/**
 * Room the rebuild needs, as bytes: twice the table and its indexes (the new
 * copy, plus the rollback journal or WAL that holds pages until the commit).
 * The whole file's size answers first, as an upper bound read from two
 * pragmas; only when that does not fit is the table measured page by page
 * (`dbstat`), which reads the table once. Null when neither can be told.
 */
function roomCheck(
  db: DatabaseType,
  table: string,
): { ok: true; needed: number | null; free: number | null } | { ok: false; needed: number; free: number } {
  const free = freeBytesBeside(db);
  if (free === null) return { ok: true, needed: null, free: null };
  const pageSize = Number(db.pragma('page_size', { simple: true }));
  const pageCount = Number(db.pragma('page_count', { simple: true }));
  const fileBound = 2 * pageSize * pageCount;
  if (free >= fileBound) return { ok: true, needed: fileBound, free };
  let measured: number;
  try {
    const names = [
      table,
      ...(
        db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?`).all(table) as Array<{
          name: string;
        }>
      ).map((r) => r.name),
    ];
    const row = db
      .prepare(`SELECT COALESCE(SUM(pgsize), 0) AS bytes FROM dbstat WHERE name IN (${names.map(() => '?').join(', ')})`)
      .get(...names) as { bytes: number };
    measured = 2 * Number(row.bytes);
  } catch {
    // No dbstat in this build: the file's size is all there is to go on.
    measured = fileBound;
  }
  return free >= measured ? { ok: true, needed: measured, free } : { ok: false, needed: measured, free };
}

class LeaveTable extends Error {}

function isConstraintError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT');
}

/** The scratch name the old table is renamed to while its rows are copied. */
export function asideName(table: string, migrationId: string): string {
  return `${table}__rebuild_${migrationId.replace(/-/g, '_')}`;
}

/**
 * Rebuild one table to the frozen statement. Call it only for a table judged
 * `differs`. Returns `left` (with the reason) when the rows cannot fit the
 * target or something names the table, `no-room` when the disk cannot hold a
 * second copy, and throws on any other failure, after the transaction has
 * rolled back.
 */
export function rebuildTable(db: DatabaseType, spec: FrozenTable, migrationId: string): RebuildOutcome {
  const { table } = spec;
  const dependents = dependentObjects(db, table);
  if (dependents.length > 0) {
    return { outcome: 'left', reason: `named by ${dependents.join(', ')}` };
  }
  const room = roomCheck(db, table);
  if (!room.ok) {
    return {
      outcome: 'no-room',
      reason: `needs about ${Math.ceil(room.needed / 1048576)} MB free beside the database, has ${Math.floor(room.free / 1048576)} MB`,
    };
  }

  const target = targetColumns(db, spec);
  const aside = asideName(table, migrationId);
  const foreignKeys = Number(db.pragma('foreign_keys', { simple: true }));
  const legacyAlter = Number(db.pragma('legacy_alter_table', { simple: true }));
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    return db.transaction((): RebuildOutcome => {
      const live = liveShape(db, table);
      const filled: Record<string, number> = {};
      const selectList: string[] = [];
      for (const name of target.names) {
        const want = target.shape.get(name)!;
        const have = live.get(name)!;
        const col = quoteIdent(name);
        const tightened = want.notnull === 1 && have.notnull === 0;
        if (tightened) {
          const { nulls } = db
            .prepare(`SELECT COUNT(*) AS nulls FROM ${quoteIdent(table)} WHERE ${col} IS NULL`)
            .get() as { nulls: number };
          if (nulls > 0 && want.dflt === null) {
            throw new LeaveTable(`${nulls} row(s) with a NULL "${name}", which the new statement refuses and gives no default for`);
          }
          if (nulls > 0) {
            filled[name] = nulls;
            selectList.push(`COALESCE(${col}, ${want.dflt})`);
            continue;
          }
        }
        selectList.push(col);
      }
      const columnList = target.names.map(quoteIdent).join(', ');
      const { total } = db.prepare(`SELECT COUNT(*) AS total FROM ${quoteIdent(table)}`).get() as { total: number };

      db.exec(`ALTER TABLE ${quoteIdent(table)} RENAME TO ${quoteIdent(aside)}`);
      db.exec(spec.createTable);
      const copied = db
        .prepare(`INSERT INTO ${quoteIdent(table)} (${columnList}) SELECT ${selectList.join(', ')} FROM ${quoteIdent(aside)}`)
        .run().changes;
      if (copied !== total) {
        throw new Error(`copied ${copied} of ${total} rows of ${table}`);
      }
      // Dropping the old table drops its indexes, which frees their names.
      db.exec(`DROP TABLE ${quoteIdent(aside)}`);
      for (const index of spec.indexes) db.exec(index);

      const stillNamed = db
        .prepare(`SELECT type, name FROM sqlite_master WHERE instr(sql, ?) > 0 OR name = ?`)
        .all(aside, aside) as Array<{ type: string; name: string }>;
      if (stillNamed.length > 0) {
        throw new Error(
          `the rebuild of ${table} left ${stillNamed.map((o) => `${o.type} ${o.name}`).join(', ')} naming the old table`,
        );
      }

      // A target with a foreign key the old table lacked keeps a row whose
      // parent is gone; it is counted, not thrown away.
      const { keys } = db.prepare(`SELECT COUNT(*) AS keys FROM pragma_foreign_key_list(?)`).get(table) as {
        keys: number;
      };
      const orphanRows =
        keys > 0
          ? (db.prepare(`SELECT COUNT(*) AS n FROM pragma_foreign_key_check(?)`).get(table) as { n: number }).n
          : 0;
      return { outcome: 'rebuilt', rows: copied, filled, orphanRows };
    })();
  } catch (error) {
    if (error instanceof LeaveTable) return { outcome: 'left', reason: error.message };
    if (isConstraintError(error)) {
      return { outcome: 'left', reason: `its rows break a constraint of the new statement: ${(error as Error).message}` };
    }
    throw error;
  } finally {
    db.pragma(`legacy_alter_table = ${legacyAlter ? 'ON' : 'OFF'}`);
    db.pragma(`foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
  }
}

/** The index name a `CREATE [UNIQUE] INDEX` statement declares. */
export function indexNameOf(statement: string): string {
  const match = /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?("([^"]+)"|([A-Za-z0-9_]+))/i.exec(statement);
  if (!match) throw new Error(`not an index statement: ${statement}`);
  return match[2] ?? match[3];
}

/** Whether two index statements differ only in spacing and double quotes. */
export function differsOnlyInSpelling(found: string, frozen: string): boolean {
  const squash = (s: string) => s.replace(/["\s]/g, '');
  return found !== frozen && squash(found) === squash(frozen);
}

/** The statement SQLite holds for an index, or null when there is no such index. */
export function indexStatement(db: DatabaseType, name: string): string | null {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) as
    | { sql: string | null }
    | undefined;
  return row?.sql ?? null;
}
