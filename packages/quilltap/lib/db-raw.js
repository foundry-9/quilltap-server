'use strict';

/**
 * Raw database access: `db sql`, `db tables`, `db count` and `db repl`. (Their
 * 4.16 spellings, `db "<SQL>"`, `db --tables`, `db --count`, `db --repl`, are
 * hidden aliases: lib/cli/aliases.js.)
 *
 * A statement that reads runs on a read-only connection. One that changes
 * anything is destructive (spec 4.17 CLI surface, §5.5): it holds the
 * instance lock, and without --write it runs inside a transaction that is
 * rolled back, so the preview reports what it would change and changes
 * nothing; the dispatcher's guard (`ctx.confirmWrite`) then decides.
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
 * Open one database through the one shared opener. It picks the
 * SQLCipher-capable build and prepares the connection as the server does:
 * qt_text() on every database (without it raw SQL cannot read inside a
 * compressed text column, and a write to chat_messages fails outright because
 * the search-index triggers call it, bug 162) and REGEXP on the LLM logs
 * (#503).
 */
function open(dataDir, pepper, which, { readonly }) {
  const spec = DATABASES[which];
  return openEncryptedDb(dbPathOf(dataDir, which), pepper, {
    readonly,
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

/**
 * Run one prepared statement for real: rows for one that returns data
 * (`… RETURNING` included), else `{ changes, lastInsertRowid }`.
 */
function execute(db, sql) {
  const stmt = db.prepare(sql);
  if (stmt.reader) {
    const rows = stmt.all();
    decodeCompressedTextInRows(rows);
    return { rows };
  }
  const info = stmt.run();
  return { changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) };
}

/** Print a statement's result as text; return its data. */
function printResult(res) {
  const sink = out();
  if (res.rows) {
    if (!sink.json) {
      if (res.rows.length === 0) sink.line('(no results)');
      else sink.table(res.rows);
    }
    return res.rows;
  }
  if (!sink.json) sink.line(`Changes: ${res.changes}`);
  return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
}

/**
 * The dry run of a statement that changes data: BEGIN, run it, count, ROLLBACK.
 * A statement that cannot run inside a transaction (VACUUM, ATTACH, a journal
 * mode change) is not previewed, and the preview says why; any other failure
 * is the statement's own (SQL_ERROR).
 */
function previewStatement(db, sql) {
  const refusal = notPreviewedReason(db, sql);
  if (refusal) return { previewed: false, changes: null, reason: refusal };
  db.exec('BEGIN');
  try {
    const stmt = db.prepare(sql);
    let changes;
    if (stmt.reader) {
      stmt.all();
      changes = db.prepare('SELECT changes() AS n').get().n;
    } else {
      changes = stmt.run().changes;
    }
    if (!db.inTransaction) {
      // The statement itself ended the transaction (COMMIT, END, ROLLBACK):
      // one statement that does that changes no rows.
      return { previewed: false, changes: null, reason: 'The statement ends a transaction; there is nothing to preview.' };
    }
    return { previewed: true, changes, reason: null };
  } catch (err) {
    if (isTransactionRefusal(err)) {
      return { previewed: false, changes: null, reason: `The statement cannot run inside a transaction (${err.message}), so it was not previewed.` };
    }
    throw sqlError(err);
  } finally {
    if (db.inTransaction) db.exec('ROLLBACK');
  }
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
    const db = open(dataDir, pepper, which, { readonly: true });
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
  const { acquireWriteLock, releaseWriteLock } = require('./lock-helpers');
  acquireWriteLock(dataDir);
  try {
    if (!input.flags.write) {
      const db = open(dataDir, pepper, which, { readonly: false });
      let preview;
      try {
        preview = { statement, database: which, ...previewStatement(db, statement) };
      } finally {
        db.close();
      }
      const sink = out();
      if (!sink.json) {
        sink.line(preview.previewed
          ? `Dry run (rolled back): this statement would change ${preview.changes} row${preview.changes === 1 ? '' : 's'} in the ${DATABASES[which].friendlyName}.`
          : `Dry run: ${preview.reason}`);
      }
      if (!(await ctx.confirmWrite(preview))) return ctx.dryRun(preview);
    }
    const db = open(dataDir, pepper, which, { readonly: false });
    try {
      let res;
      try {
        res = execute(db, statement);
      } catch (err) {
        throw sqlError(err);
      }
      return printResult(res);
    } finally {
      db.close();
    }
  } finally {
    releaseWriteLock(dataDir);
  }
}

/** `db tables`: the table names of one database. */
async function tables(input, ctx) {
  const which = input.flags.database || 'main';
  const { dataDir, pepper } = await instanceKey(ctx);
  requireDbFile(dbPathOf(dataDir, which));
  const db = open(dataDir, pepper, which, { readonly: true });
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
    const db = open(dataDir, pepper, which, { readonly: true });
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
  const { acquireWriteLock, releaseWriteLock } = require('./lock-helpers');
  if (writable) acquireWriteLock(dataDir);
  try {
    const db = open(dataDir, pepper, which, { readonly: !writable });
    try {
      await runRepl(db, { dbPath, writable });
      return null;
    } finally {
      db.close();
    }
  } finally {
    if (writable) releaseWriteLock(dataDir);
  }
}

module.exports = { handlers: { sql, tables, count, repl }, DATABASES, previewStatement, runRepl, stripLeadingComments };
