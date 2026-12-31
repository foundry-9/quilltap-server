/**
 * What a statement changed besides the rows it names.
 *
 * SQLite's `changes()` leaves out what follows from a statement: rows deleted
 * by `ON DELETE CASCADE`, references set to null, rows a trigger writes.
 * `total_changes()` has them, but counts the search index's own rows too, so
 * on its own it says that something happened and not what.
 *
 * {@link watchStatement} looks at a statement before it runs. Its `EXPLAIN`
 * lists, after the statement's own program, the program of every foreign-key
 * action and trigger it can fire, and each names the tables it opens for
 * writing. Only those tables are ever counted, and only when the totals say
 * that something else did change.
 *
 * SQLite promises no format for `EXPLAIN`, and the published CLI may meet a
 * newer one, so a program that cannot be read is "unknown" and never "nothing
 * else": every row must have the columns, every table opened for writing must
 * be one the schema has, each must be seen written, the totals must agree with
 * the plan, and the reader must first find what it should in a cascade it
 * knows ({@link checkReader}).
 *
 * Left out of every report: virtual tables, their shadow tables, and the
 * ordinary tables that are part of an index ({@link INDEX_COMPANION_TABLES}).
 * Not seen: a row of the statement's own table that `INSERT OR REPLACE` or
 * `UPDATE OR REPLACE` removed when nothing else changed with it, because
 * SQLite counts it nowhere.
 *
 * Used by the CLI's `db sql` and `db repl`, through its core bundle
 * (`lib/cli-core/`), so it stays pure: no logger. It never throws: the
 * statement has its own result, and a failure to measure comes back beside it
 * as `problem`.
 *
 * @module lib/database/backends/sqlite/statement-effects
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { getErrorMessage } from '@/lib/error-utils';

/** What else a statement changes, counted inside the transaction it ran in. */
export interface OtherRows {
  /** Rows added (or, negative, removed) per table, beyond the statement's own; null when not measured. */
  otherRows: Record<string, number> | null;
  /** Tables that may have changed in a way `otherRows` does not show; null when not measured. */
  otherRowsMayChangeIn: string[] | null;
  /** Why there is no measurement, or null. */
  problem: string | null;
}

/** Whether a statement changed rows beyond its own. */
export interface OtherRowsChanged {
  /**
   * Null when not measured. An index's own rows are in the totals and cannot be
   * told apart here, so a statement that writes an index and could have reached
   * another table, but did not, answers true.
   */
  otherRowsChanged: boolean | null;
  problem: string | null;
}

export interface StatementWatch {
  /**
   * After the statement: did anything but its own rows (and an index) change?
   * `changes` is the rows it names; leave it out for one that returned rows,
   * whose driver call does not say.
   */
  changedOthers(changes?: number): OtherRowsChanged;
  /**
   * Run the statement again between two counts: which tables change, and by how
   * many rows. The caller has undone the first run, and holds one transaction
   * around this call that it rolls back, so nobody writes between the counts.
   * `run` answers the rows the statement names.
   */
  countOthers(run: () => number): OtherRows;
}

/**
 * Ordinary tables that are part of a search index, and so are left out like
 * the index's own: SQLite marks only the tables it made itself as shadow
 * tables. `chat_messages_fts_map` gives the message index its row numbers
 * (`chat-message-fts.ts`). A test compares the schema snapshot with this list.
 */
export const INDEX_COMPANION_TABLES: readonly string[] = ['chat_messages_fts_map'];

/**
 * What the statement's own program does to its own table. `mixed` is an upsert
 * or a replace, where a row count does not say which rows were whose.
 */
type OwnWrites = 'delete' | 'update' | 'insert' | 'mixed';

/** What a statement's compiled program says it writes. */
interface WritePlan {
  /** The statement's own table, or null (a view, a virtual table, a schema change). */
  own: string | null;
  ownWrites: OwnWrites;
  /** The ordinary tables that foreign-key actions and triggers can write. */
  reached: string[];
  /** Those of `reached` in which they can write a row, and so change one in place. */
  written: Set<string>;
  /** Whether any program writes an index, whose rows are in the totals. */
  writesIndex: boolean;
}

interface ExplainRow {
  addr: number;
  opcode: string;
  p1: number;
  p2: number;
  p3: number;
  p5: number;
}

interface TablePage {
  name: string;
  /** One a person would call a table: not SQLite's, not part of an index. */
  ordinary: boolean;
  withoutRowid: boolean;
}

/** On `OpenWrite`: p2 is a register that holds the root page, not the page (`CREATE TABLE`). */
const ROOT_PAGE_IN_REGISTER = 0x10;
/** On `Insert`: the row takes the place of one the statement is updating. */
const IS_UPDATE = 0x04;

/** The rows the last statement on this connection named (for one that returned rows, whose driver call has no count). */
export function statementChanges(db: DatabaseType): number {
  return (db.prepare('SELECT changes() AS n').get() as { n: number }).n;
}

function totalChanges(db: DatabaseType): number {
  return (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
}

/** The table behind each root page: its own, or one of its indexes'. */
function tablesByRootPage(db: DatabaseType): Map<number, TablePage> {
  const listed = db.prepare('PRAGMA table_list').all() as { schema: string; name: string; type: string; wr: number }[];
  const main = new Map(listed.filter((t) => t.schema === 'main').map((t) => [t.name, t]));
  const pages = db.prepare('SELECT tbl_name AS name, rootpage AS page FROM sqlite_master WHERE rootpage > 0').all() as { name: string; page: number }[];
  const byPage = new Map<number, TablePage>([[1, { name: 'sqlite_schema', ordinary: false, withoutRowid: false }]]);
  for (const { name, page } of pages) {
    const table = main.get(name);
    if (!table) throw new Error(`SQLite lists no table "${name}"`);
    byPage.set(page, {
      name,
      ordinary: table.type === 'table' && !name.startsWith('sqlite_') && !INDEX_COMPANION_TABLES.includes(name),
      withoutRowid: table.wr === 1,
    });
  }
  return byPage;
}

function explain(db: DatabaseType, sql: string): ExplainRow[] {
  const program = db.prepare(`EXPLAIN ${sql}`).all() as ExplainRow[];
  const readable = program.length > 0 && program[0].addr === 0 && program.every((op) =>
    typeof op.opcode === 'string' && [op.addr, op.p1, op.p2, op.p3, op.p5].every((n) => typeof n === 'number'));
  if (!readable) throw new Error("this version of SQLite describes a statement's program in another way");
  return program;
}

function readWritePlan(db: DatabaseType, sql: string): WritePlan {
  const program = explain(db, sql);
  const tables = tablesByRootPage(db);
  const reached = new Set<string>();
  const written = new Set<string>();
  /** Tables a cascade or a trigger opened, and those it was then seen to write. */
  const opened = new Set<string>();
  const touched = new Set<string>();
  let own: string | null = null;
  let ownInserts = 0;
  let ownUpdates = 0;
  let ownRemovals = 0;
  let ownMixed = false;
  let writesIndex = false;
  // Each program numbers its instructions from 0 and its cursors on its own.
  // The first is the statement's; the rest are actions and triggers.
  let programs = 0;
  let cursors = new Map<number, TablePage>();

  const open = (page: number): TablePage => {
    const table = tables.get(page);
    if (!table) throw new Error(`the statement writes a page (${page}) that belongs to no known table`);
    if (programs === 1) {
      if (!table.name.startsWith('sqlite_')) own ??= table.name;
    } else if (table.ordinary) {
      reached.add(table.name);
    } else {
      writesIndex = true;
    }
    return table;
  };

  for (const op of program) {
    if (op.addr === 0) {
      programs++;
      cursors = new Map();
    }
    const inOwn = programs === 1;
    switch (op.opcode) {
      case 'OpenWrite':
        // Database 0 is main; a temporary table is not part of the report.
        if (op.p3 === 0 && !(op.p5 & ROOT_PAGE_IN_REGISTER)) {
          const table = open(op.p2);
          cursors.set(op.p1, table);
          if (!inOwn) opened.add(table.name);
        }
        break;
      case 'Clear':
        if (op.p2 === 0) open(op.p1);
        break;
      case 'VUpdate':
        writesIndex = true;
        break;
      case 'Insert':
      case 'IdxInsert':
      case 'Delete':
      case 'IdxDelete': {
        const table = cursors.get(op.p1);
        if (!table) break;
        const inserts = op.opcode === 'Insert' || op.opcode === 'IdxInsert';
        if (!inOwn) {
          touched.add(table.name);
          if (inserts) written.add(table.name);
        } else if (table.name === own) {
          if (!inserts) ownRemovals++;
          // A table without a rowid is itself an index, whose program does not
          // say whether it updates.
          else if (table.withoutRowid) ownMixed = true;
          else if (op.opcode === 'Insert' && op.p5 & IS_UPDATE) ownUpdates++;
          else if (op.opcode === 'Insert') ownInserts++;
        }
        break;
      }
    }
  }
  for (const name of opened) {
    if (!touched.has(name)) throw new Error(`the statement can write "${name}" in a way that is not understood`);
  }

  let ownWrites: OwnWrites = 'delete';
  if (ownMixed || (ownInserts > 0 && (ownUpdates > 0 || ownRemovals > 0))) ownWrites = 'mixed';
  else if (ownUpdates > 0) ownWrites = 'update';
  else if (ownInserts > 0) ownWrites = 'insert';
  return { own, ownWrites, reached: [...reached].sort(), written, writesIndex };
}

/**
 * Read plans whose answer is known, on a throwaway in-memory database of the
 * same driver, and so of the same SQLite. Throws when the reader does not find
 * the cascade, the reference set to null, or which way the table is written.
 */
function checkReader(db: DatabaseType): void {
  const scratch = new (db.constructor as new (file: string) => DatabaseType)(':memory:');
  try {
    scratch.exec(`
      CREATE TABLE parent (id TEXT PRIMARY KEY);
      CREATE TABLE gone (parentId TEXT REFERENCES parent(id) ON DELETE CASCADE);
      CREATE TABLE kept (parentId TEXT REFERENCES parent(id) ON DELETE SET NULL);
    `);
    const seen = [
      "DELETE FROM parent WHERE id = 'a'",
      "INSERT INTO parent VALUES ('a')",
      "UPDATE gone SET parentId = 'a'",
    ].map((sql) => {
      const plan = readWritePlan(scratch, sql);
      return [plan.own, plan.ownWrites, ...plan.reached, '/', ...plan.written].join(' ');
    });
    if (seen.join('; ') !== 'parent delete gone kept / kept; parent insert /; gone update /') {
      throw new Error("this version of SQLite describes a statement's program in another way");
    }
  } finally {
    scratch.close();
  }
}

/** The row count of each table; 0 for one the statement dropped. */
function countRows(db: DatabaseType, tables: readonly string[]): Map<string, number> {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  return new Map(tables.map((name) => {
    if (!exists.get(name)) return [name, 0];
    return [name, (db.prepare(`SELECT count(*) AS n FROM "${name.replace(/"/g, '""')}"`).get() as { n: number }).n];
  }));
}

/** A table's net change less the statement's own rows, or null when the two cannot be told apart. */
function netBeyondOwn(net: number, table: string, plan: WritePlan, changes: number): number | null {
  if (table !== plan.own) return net;
  switch (plan.ownWrites) {
    case 'delete': return net + changes;
    case 'insert': return net - changes;
    case 'update': return net;
    case 'mixed': return null;
  }
}

/** Look at a statement that is about to run on this connection. */
export function watchStatement(db: DatabaseType, sql: string): StatementWatch {
  let plan: WritePlan;
  let before: number;
  try {
    checkReader(db);
    plan = readWritePlan(db, sql);
    before = totalChanges(db);
  } catch (err) {
    const problem = getErrorMessage(err);
    return {
      changedOthers: () => ({ otherRowsChanged: null, problem }),
      countOthers: () => ({ otherRows: null, otherRowsMayChangeIn: null, problem }),
    };
  }

  return {
    changedOthers(given) {
      try {
        const changes = given ?? statementChanges(db);
        const beyondOwn = totalChanges(db) - before - changes;
        if (beyondOwn > 0 && plan.reached.length === 0 && !plan.writesIndex) {
          throw new Error('more rows changed than the statement was seen to write');
        }
        return { otherRowsChanged: beyondOwn > 0 && plan.reached.length > 0, problem: null };
      } catch (err) {
        return { otherRowsChanged: null, problem: getErrorMessage(err) };
      }
    },
    countOthers(run) {
      try {
        const earlier = countRows(db, plan.reached);
        const totalBefore = totalChanges(db);
        const changes = run();
        let unexplained = totalChanges(db) - totalBefore - changes;
        const after = countRows(db, plan.reached);
        const otherRows: Record<string, number> = {};
        const unclear = new Set(plan.written);
        for (const table of plan.reached) {
          const net = netBeyondOwn((after.get(table) ?? 0) - (earlier.get(table) ?? 0), table, plan, changes);
          if (net === null) unclear.add(table);
          else if (net !== 0) {
            otherRows[table] = net;
            unexplained -= Math.abs(net);
          }
        }
        const mayChange = unexplained > 0 ? plan.reached.filter((table) => unclear.has(table)) : [];
        return { otherRows, otherRowsMayChangeIn: mayChange, problem: null };
      } catch (err) {
        return { otherRows: null, otherRowsMayChangeIn: null, problem: getErrorMessage(err) };
      }
    },
  };
}
