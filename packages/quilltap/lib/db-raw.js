'use strict';

/**
 * Raw database access: `db sql`, `db tables`, `db count` and `db repl`.
 *
 * A statement that reads runs on a read-only connection. One that changes
 * anything is destructive (spec 4.17 CLI surface, §5.5): it holds the
 * instance lock (./write-door.js), and without --write it runs inside a transaction that is
 * rolled back, so the preview reports what it would change and changes
 * nothing; the dispatcher's guard (`ctx.confirmWrite`) then decides. What else
 * changes with the statement (a cascade, a trigger) is the core's to measure
 * (lib/database/backends/sqlite/statement-effects.ts).
 */

const fs = require('fs');
const path = require('path');
const {
  printDefaultInstanceHint,
  loadDbKey,
  openEncryptedDb,
  decodeCompressedTextInRows,
} = require('./db-helpers');
const { out } = require('./cli/output');
const { CliError } = require('./cli/errors');
const { withWriteSession } = require('./write-door');

/** The server's own modules, bundled for the CLI; loaded on first use. */
function cliCore() {
  return require('./cli-core.generated');
}

/** The three databases, by their --database name. */
const DATABASES = {
  main: { filename: 'quilltap.db', friendlyName: 'main database', connection: 'main' },
  logs: { filename: 'quilltap-llm-logs.db', friendlyName: 'LLM logs database', connection: 'llm-logs' },
  mounts: { filename: 'quilltap-mount-index.db', friendlyName: 'mount index database', connection: 'mount-index' },
};

/** Where `db count` looks for a table, in order (as `db schema <table>` does). */
const LOOKUP_ORDER = ['main', 'logs', 'mounts'];

/** The instance's data directory and key, once per run. */
async function instanceKey(ctx) {
  const resolved = ctx.instance();
  printDefaultInstanceHint(resolved);
  const pepper = await loadDbKey(resolved.dataDir, resolved.passphrase);
  return { dataDir: resolved.dataDir, pepper };
}

function dbPathOf(dataDir, which) {
  return path.join(dataDir, DATABASES[which].filename);
}

function requireDbFile(dbPath) {
  if (!fs.existsSync(dbPath)) {
    throw new CliError('NOT_FOUND', `Database not found: ${dbPath}`);
  }
}

/**
 * Open one database to read, through the one shared opener. It picks the
 * SQLCipher-capable build and prepares the connection as the server does:
 * qt_text() on every database (without it raw SQL cannot read inside a
 * compressed text column, and a write to chat_messages fails outright because
 * the search-index triggers call it, bug 162) and REGEXP on the LLM logs
 * (#503). One that will be written to comes from the write door.
 */
function openReadOnly(dataDir, pepper, which) {
  const spec = DATABASES[which];
  return openEncryptedDb(dbPathOf(dataDir, which), pepper, {
    readonly: true,
    friendlyName: spec.friendlyName,
    connection: spec.connection,
  });
}

/** The table name list of an open database. */
function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((t) => t.name);
}

function isReadOnlyError(err) {
  return /readonly|read-only/i.test(err && err.message ? err.message : '');
}

/** Whether a statement failed only because it cannot run inside a transaction. */
function isTransactionRefusal(err) {
  return /\btransaction\b/i.test(err && err.message ? err.message : '');
}

/** Statements whose effect a rollback would not undo (ATTACH creates its file), so never run in a preview. */
const NOT_PREVIEWED = /^(ATTACH|DETACH|VACUUM)\b/i;

/** The statement without its leading whitespace and comments (`-- …` and `/* … *\/`, repeatedly). */
function stripLeadingComments(sql) {
  let s = String(sql);
  for (;;) {
    const t = s.replace(/^\s+/, '');
    if (t.startsWith('--')) {
      const nl = t.indexOf('\n');
      s = nl === -1 ? '' : t.slice(nl + 1);
    } else if (t.startsWith('/*')) {
      const end = t.indexOf('*/', 2);
      s = end === -1 ? '' : t.slice(end + 2);
    } else {
      return t;
    }
  }
}

/**
 * Why a statement must not run in a preview, or null. The driver decides what
 * the statement does, whatever its spelling: `EXPLAIN` compiles it without
 * running it, and its program names the attach and detach functions and the
 * Vacuum opcode (`VACUUM`, `VACUUM INTO`). The leading keyword, comments
 * stripped, is the second check.
 */
function notPreviewedReason(db, sql) {
  const reason = 'ATTACH, DETACH and VACUUM act outside the transaction (ATTACH and VACUUM INTO can create a file), so they are not previewed.';
  if (NOT_PREVIEWED.test(stripLeadingComments(sql))) return reason;
  let program;
  try {
    program = db.prepare(`EXPLAIN ${sql}`).all();
  } catch {
    // The statement does not compile; running it reports its own error.
    return null;
  }
  const escapes = program.some((op) => op.opcode === 'Vacuum'
    || (op.opcode === 'Function' && /^sqlite_(attach|detach)\b/.test(String(op.p4 || ''))));
  return escapes ? reason : null;
}

/** A failed statement: SQL_ERROR (exit 1). */
function sqlError(err) {
  if (err instanceof CliError) return err;
  return new CliError('SQL_ERROR', err.message);
}

/** Say that what else a statement changes is not known. Its own result stands. */
function warnUnmeasured(problem) {
  out().warn('OTHER_ROWS_UNKNOWN', `Could not tell what else this statement changes (${problem}).`);
}

/**
 * Run one prepared statement for real: rows for one that returns data
 * (`… RETURNING` included), else `{ changes, lastInsertRowid }`. One that can
 * write also has `otherRowsChanged`: whether rows it does not name changed
 * with it (null when that could not be told).
 */
function execute(db, sql) {
  const stmt = db.prepare(sql);
  const watch = stmt.readonly ? null : cliCore().watchStatement(db, sql);
  let res;
  // For rows, the watch asks SQLite itself how many there were: from here on
  // the change is made, and nothing about measuring it may fail the statement.
  let changes;
  if (stmt.reader) {
    const rows = stmt.all();
    res = { rows };
  } else {
    const info = stmt.run();
    changes = info.changes;
    res = { changes, lastInsertRowid: Number(info.lastInsertRowid) };
  }
  const { otherRowsChanged, problem } = watch ? watch.changedOthers(changes) : { otherRowsChanged: false, problem: null };
  if (problem) warnUnmeasured(problem);
  if (stmt.reader) decodeCompressedTextInRows(res.rows);
  return { ...res, otherRowsChanged };
}

/**
 * After a real run: say that other rows changed with the statement's own.
 * `previewShown` when the person has just answered the preview that counted them.
 */
function warnOtherRowsChanged(res, { previewShown = false } = {}) {
  if (!res.otherRowsChanged) return;
  const message = 'Rows that the statement does not name changed with it, through a foreign key or a trigger.'
    + (previewShown ? '' : ' Next time, --dry-run counts them first.');
  out().warn('OTHER_ROWS_CHANGED', message, { text: message });
}

/** Print a statement's result as text; return its data. */
function printResult(res, opts) {
  const sink = out();
  warnOtherRowsChanged(res, opts);
  if (res.rows) {
    if (!sink.json) {
      if (res.rows.length === 0) sink.line('(no results)');
      else sink.table(res.rows);
    }
    return res.rows;
  }
  if (!sink.json) sink.line(`Changes: ${res.changes}`);
  return { changes: res.changes, lastInsertRowid: res.lastInsertRowid, otherRowsChanged: res.otherRowsChanged };
}

/** What a statement that was not run changes elsewhere: not measured. */
const NOT_MEASURED = { otherRows: null, otherRowsMayChangeIn: null };

function rowCount(n) {
  return `${n} row${n === 1 ? '' : 's'}`;
}

/** What else a previewed statement would change, as lines of text (none when nothing would). */
function otherRowsLines({ otherRows, otherRowsMayChangeIn }) {
  const entries = Object.entries(otherRows || {});
  const removed = entries.filter(([, n]) => n < 0).map(([table, n]) => `${rowCount(-n)} from ${table}`);
  const added = entries.filter(([, n]) => n > 0).map(([table, n]) => `${rowCount(n)} to ${table}`);
  const lines = [];
  if (removed.length) lines.push(`It would also remove ${removed.join(', ')}.`);
  if (added.length) lines.push(`It would also add ${added.join(', ')}.`);
  if (otherRowsMayChangeIn && otherRowsMayChangeIn.length) {
    lines.push(`Rows of ${otherRowsMayChangeIn.join(', ')} may change too, in a way that is not counted here (such as a reference set to null).`);
  }
  return lines;
}

/** Run `work` in a transaction that is always rolled back. */
function rolledBack(db, work) {
  db.exec('BEGIN');
  try {
    return work();
  } finally {
    if (db.inTransaction) db.exec('ROLLBACK');
  }
}

/**
 * The dry run of a statement that changes data: BEGIN, run it, ROLLBACK.
 * `changes` is the rows the statement names; `otherRows` and
 * `otherRowsMayChangeIn` are what goes with them, null when not measured. When
 * other rows did change, a second rolled-back run counts them.
 * A statement that cannot run inside a transaction (VACUUM, ATTACH, a journal
 * mode change) is not previewed, and the preview says why; any other failure
 * is the statement's own (SQL_ERROR).
 */
function previewStatement(db, sql) {
  const notPreviewed = (reason) => ({ previewed: false, changes: null, reason, ...NOT_MEASURED });
  const refusal = notPreviewedReason(db, sql);
  if (refusal) return notPreviewed(refusal);
  const core = cliCore();
  const run = () => {
    const stmt = db.prepare(sql);
    if (!stmt.reader) return stmt.run().changes;
    stmt.all();
    return core.statementChanges(db);
  };
  let watch;
  let changes;
  let first;
  try {
    const ended = rolledBack(db, () => {
      watch = core.watchStatement(db, sql);
      changes = run();
      // The statement itself ended the transaction (COMMIT, END, ROLLBACK):
      // one statement that does that changes no rows.
      if (!db.inTransaction) return true;
      first = watch.changedOthers(changes);
      return false;
    });
    if (ended) return notPreviewed('The statement ends a transaction; there is nothing to preview.');
  } catch (err) {
    if (isTransactionRefusal(err)) {
      return notPreviewed(`The statement cannot run inside a transaction (${err.message}), so it was not previewed.`);
    }
    throw sqlError(err);
  }
  let others = { otherRows: {}, otherRowsMayChangeIn: [], problem: null };
  if (first.problem) others = { ...NOT_MEASURED, problem: first.problem };
  else if (first.otherRowsChanged) {
    try {
      others = rolledBack(db, () => watch.countOthers(run));
    } catch (err) {
      others = { ...NOT_MEASURED, problem: err.message };
    }
  }
  const { problem, ...measured } = others;
  if (problem) warnUnmeasured(problem);
  return { previewed: true, changes, reason: null, ...measured };
}

/** `db sql "<SQL>"`: rows for a read; for a change, the guarded write. */
async function sql(input, ctx) {
  const statement = input.args[0];
  const which = input.flags.database || 'main';
  const { dataDir, pepper } = await instanceKey(ctx);
  const dbPath = dbPathOf(dataDir, which);
  requireDbFile(dbPath);

  // First, on a read-only connection: a statement that only reads runs here.
  {
    const db = openReadOnly(dataDir, pepper, which);
    try {
      let stmt;
      try {
        stmt = db.prepare(statement);
      } catch (err) {
        throw sqlError(err);
      }
      if (stmt.reader) {
        try {
          const rows = stmt.all();
          decodeCompressedTextInRows(rows);
          return printResult({ rows });
        } catch (err) {
          // `INSERT … RETURNING` returns rows and writes: it is a change.
          if (!isReadOnlyError(err)) throw sqlError(err);
        }
      }
    } finally {
      db.close();
    }
  }

  // A statement that changes data: destructive (§5.5).
  ctx.refuseIfReadOnly('destructive', 'with a statement that changes data');
  const { connection } = DATABASES[which];
  return withWriteSession({ dataDir, pepper }, { purpose: 'change' }, async ({ openForWrite }) => {
    if (!input.flags.write) {
      const db = openForWrite(connection);
      let preview;
      try {
        preview = { statement, database: which, ...previewStatement(db, statement) };
      } finally {
        db.close();
      }
      const sink = out();
      if (!sink.json) {
        sink.line(preview.previewed
          ? `Dry run (rolled back): this statement would change ${rowCount(preview.changes)} in the ${DATABASES[which].friendlyName}.`
          : `Dry run: ${preview.reason}`);
        for (const line of otherRowsLines(preview)) sink.line(line);
      }
      if (!(await ctx.confirmWrite(preview))) return ctx.dryRun(preview);
    }
    const db = openForWrite(connection);
    try {
      let res;
      try {
        res = execute(db, statement);
      } catch (err) {
        throw sqlError(err);
      }
      return printResult(res, { previewShown: !input.flags.write });
    } finally {
      db.close();
    }
  });
}

/** `db tables`: the table names of one database. */
async function tables(input, ctx) {
  const which = input.flags.database || 'main';
  const { dataDir, pepper } = await instanceKey(ctx);
  requireDbFile(dbPathOf(dataDir, which));
  const db = openReadOnly(dataDir, pepper, which);
  try {
    const names = tableNames(db);
    if (!out().json) for (const t of names) out().line(t);
    return names;
  } catch (err) {
    throw sqlError(err);
  } finally {
    db.close();
  }
}

/**
 * `db count <table>`: `{ table, database, count }`. Without --database, the
 * first database that holds the table (main, then the LLM logs, then the
 * mount index).
 */
async function count(input, ctx) {
  const table = input.args[0];
  const { dataDir, pepper } = await instanceKey(ctx);
  const order = input.flags.database ? [input.flags.database] : LOOKUP_ORDER;
  // No database file at all (a wrong -d) is "not found", not "no such table".
  if (!order.some((which) => fs.existsSync(dbPathOf(dataDir, which)))) {
    requireDbFile(dbPathOf(dataDir, order[0]));
  }
  for (const which of order) {
    const dbPath = dbPathOf(dataDir, which);
    if (!fs.existsSync(dbPath)) continue;
    const db = openReadOnly(dataDir, pepper, which);
    try {
      if (!tableNames(db).includes(table)) continue;
      const row = db.prepare(`SELECT count(*) AS count FROM "${table.replace(/"/g, '""')}"`).get();
      if (!out().json) out().line(String(row.count));
      return { table, database: which, count: row.count };
    } catch (err) {
      throw sqlError(err);
    } finally {
      db.close();
    }
  }
  throw new CliError(
    'NOT_FOUND',
    input.flags.database
      ? `No table "${table}" in the ${DATABASES[input.flags.database].friendlyName}.`
      : `No table "${table}" in the main database, the LLM logs or the mount index.`,
    { hint: 'Run "quilltap db schema --grep <text>" to find a table by part of its name.' },
  );
}

/**
 * The interactive prompt. Its results print through the sink; readline draws
 * the prompt and edits the line on the terminal (`input`/`output`, stdin and
 * stdout unless a test passes streams). Resolves when the input closes.
 */
function runRepl(db, { dbPath, writable, input = process.stdin, output = process.stdout }) {
  const sink = out();
  const readline = require('readline');
  const rl = readline.createInterface({ input, output, prompt: 'quilltap> ' });
  sink.line(`Connected to ${dbPath}${writable ? '  (read-write — instance lock held)' : '  (read-only)'}`);
  sink.line('Type .tables, .schema <table>, .cols <table>, .find <text>, or SQL. Ctrl+D to exit.\n');
  rl.prompt();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) { rl.prompt(); return; }
    try {
      if (trimmed === '.tables') {
        for (const t of tableNames(db)) sink.line(t);
      } else if (trimmed.startsWith('.schema')) {
        const table = trimmed.split(/\s+/)[1];
        if (!table) { sink.line('Usage: .schema <table>'); }
        else {
          const row = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table);
          sink.line(row ? row.sql : `Table '${table}' not found`);
        }
      } else if (trimmed.startsWith('.cols')) {
        const table = trimmed.split(/\s+/)[1];
        if (!table) { sink.line('Usage: .cols <table>'); }
        else {
          const cols = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all();
          if (cols.length === 0) sink.line(`Table '${table}' not found`);
          else sink.table(cols.map(c => ({
            name: c.name, type: c.type,
            notNull: c.notnull ? 'NOT NULL' : '',
            default: c.dflt_value === null ? '' : c.dflt_value,
            pk: c.pk ? 'pk' : '',
          })));
        }
      } else if (trimmed.startsWith('.find')) {
        const needle = trimmed.slice(5).trim();
        if (!needle) { sink.line('Usage: .find <text>'); }
        else {
          const lc = needle.toLowerCase();
          const matches = [];
          for (const t of tableNames(db)) {
            const tableHit = t.toLowerCase().includes(lc);
            const cols = db.prepare(`PRAGMA table_info("${t.replace(/"/g, '""')}")`).all();
            const colHits = cols.filter(c => c.name.toLowerCase().includes(lc)).map(c => c.name);
            if (tableHit || colHits.length) matches.push({ table: t, tableMatch: tableHit, columns: colHits });
          }
          if (matches.length === 0) sink.line(`No tables or columns matching '${needle}'`);
          else for (const m of matches) {
            const flag = m.tableMatch ? '*' : ' ';
            sink.line(`${flag} ${m.table}${m.columns.length ? '  ' + m.columns.map(c => '.' + c).join(', ') : ''}`);
          }
        }
      } else {
        const res = execute(db, trimmed);
        if (res.rows) {
          if (res.rows.length === 0) sink.line('(no results)');
          else sink.table(res.rows);
        } else {
          sink.line(`Changes: ${res.changes}`);
        }
        warnOtherRowsChanged(res);
      }
    } catch (err) {
      // One failed line; the prompt carries on.
      sink.errorLine(`Error: ${err.message}`);
      if (!writable && isReadOnlyError(err)) {
        sink.errorLine('This REPL is read-only. Exit and re-run as `quilltap db repl --write` to make changes.');
      }
    }
    rl.prompt();
  });
  return new Promise((resolve) => rl.on('close', resolve));
}

/**
 * `db repl [--write]`. Read-write (`--write`, destructive) claims the instance
 * lock first so a server starting mid-session refuses to run, and refuses
 * (LOCKED, exit 5) while a live instance holds it.
 */
async function repl(input, ctx) {
  const which = input.flags.database || 'main';
  const writable = Boolean(input.flags.write);
  const { dataDir, pepper } = await instanceKey(ctx);
  const dbPath = dbPathOf(dataDir, which);
  requireDbFile(dbPath);
  const session = async (db) => {
    try {
      await runRepl(db, { dbPath, writable });
      return null;
    } finally {
      db.close();
    }
  };
  if (!writable) return session(openReadOnly(dataDir, pepper, which));
  return withWriteSession({ dataDir, pepper }, { purpose: 'change' }, ({ openForWrite }) =>
    session(openForWrite(DATABASES[which].connection)));
}

module.exports = { handlers: { sql, tables, count, repl }, DATABASES, previewStatement, runRepl, stripLeadingComments };
