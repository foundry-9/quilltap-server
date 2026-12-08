'use strict';

/**
 * `quilltap db` with no verb: raw SQL (`db "<SQL>"`), `--tables`,
 * `--count <table>`, `--repl`, and the lock commands (`--lock-status`,
 * `--lock-clean`, `--lock-override`, in lib/lock-commands.js). The database
 * opens read-only; `--write` opens it read-write and holds the instance lock
 * while it runs.
 */

const fs = require('fs');
const path = require('path');
const {
  printDefaultInstanceHint,
  loadDbKey,
  openEncryptedDb,
  decodeCompressedTextInRows,
} = require('./db-helpers');
const { handleLockCommand } = require('./lock-commands');
const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');

/** What raw `db` reads, from what the parser read. */
function options(input) {
  const { flags } = input;
  return {
    useLlmLogs: Boolean(flags['llm-logs']),
    useMountPoints: Boolean(flags['mount-points']),
    showTables: Boolean(flags.tables),
    countTable: flags.count !== undefined ? flags.count : '',
    repl: Boolean(flags.repl),
    writable: Boolean(flags.write),
    sql: input.args.length ? input.args[0] : '',
    lockStatus: Boolean(flags['lock-status']),
    lockClean: Boolean(flags['lock-clean']),
    lockOverride: Boolean(flags['lock-override']),
  };
}

/** The table name list of an open database. */
function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((t) => t.name);
}

/** A failed statement: SQL_ERROR (exit 1), with the read-only advice when that is why. */
function sqlError(err, { writable, sql }) {
  if (!writable && /readonly|read-only/i.test(err.message)) {
    return new CliError('SQL_ERROR', 'This database was opened read-only, so it cannot be modified.', {
      hint:
        'Re-run with --write to make changes — it claims the instance lock while it runs\n' +
        'and refuses if another Quilltap instance is using the database. For example:\n' +
        `  quilltap db --write ${sql ? JSON.stringify(sql) : '"UPDATE ..."'}`,
    });
  }
  return new CliError('SQL_ERROR', err.message);
}

/**
 * The interactive prompt. Its results print through the sink; readline draws
 * the prompt and edits the line on the terminal. Resolves when stdin closes.
 */
function runRepl(db, { dbPath, writable }) {
  const sink = out();
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'quilltap> ' });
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
        const stmt = db.prepare(trimmed);
        if (stmt.reader) {
          const rows = stmt.all();
          decodeCompressedTextInRows(rows);
          if (rows.length === 0) sink.line('(no results)');
          else sink.table(rows);
        } else {
          const info = stmt.run();
          sink.line(`Changes: ${info.changes}`);
        }
      }
    } catch (err) {
      // One failed line; the prompt carries on.
      sink.errorLine(`Error: ${err.message}`);
      if (!writable && /readonly|read-only/i.test(err.message)) {
        sink.errorLine('This REPL is read-only. Exit and re-run as `quilltap db --repl --write` to make changes.');
      }
    }
    rl.prompt();
  });
  return new Promise((resolve) => rl.on('close', resolve));
}

async function raw(input, ctx) {
  const {
    useLlmLogs, useMountPoints, showTables, countTable, repl, writable, sql,
    lockStatus, lockClean, lockOverride,
  } = options(input);
  const json = out().json;

  // Nothing to do: the help, before any instance or key is touched.
  if (!showTables && !countTable && !repl && !sql && !lockStatus && !lockClean && !lockOverride) {
    const { renderHelp } = require('./cli/help');
    const text = renderHelp(['db']);
    if (!json) out().line(text);
    return { text };
  }
  if (repl && json) {
    throw new CliUsageError('FLAG_CONFLICT', '--repl is interactive and has no JSON output; drop --json.');
  }
  if (useLlmLogs && useMountPoints) {
    throw new CliUsageError('FLAG_CONFLICT', '--llm-logs and --mount-points are mutually exclusive');
  }

  const resolved = ctx.instance();
  printDefaultInstanceHint(resolved);
  const dataDir = resolved.dataDir;
  const passphrase = resolved.passphrase;

  // ---- Instance lock commands (no database open required) ----
  if (lockStatus || lockClean || lockOverride) {
    return handleLockCommand(dataDir, { lockStatus, lockClean, lockOverride });
  }

  let dbFilename;
  let dbFriendlyName;
  let dbConnection;
  if (useLlmLogs) { dbFilename = 'quilltap-llm-logs.db'; dbFriendlyName = 'LLM logs database'; dbConnection = 'llm-logs'; }
  else if (useMountPoints) { dbFilename = 'quilltap-mount-index.db'; dbFriendlyName = 'mount index database'; dbConnection = 'mount-index'; }
  else { dbFilename = 'quilltap.db'; dbFriendlyName = 'main database'; dbConnection = 'main'; }
  const dbPath = path.join(dataDir, dbFilename);

  if (!fs.existsSync(dbPath)) {
    throw new CliError('NOT_FOUND', `Database not found: ${dbPath}`);
  }

  const pepper = await loadDbKey(dataDir, passphrase);

  // Read-write opens (`--write`, optionally with `--repl`) must claim the
  // instance lock first so a server starting mid-operation refuses to run.
  // Refuses (LOCKED, exit 5; no override) if a live instance already holds it.
  const { acquireWriteLock, releaseWriteLock } = require('./lock-helpers');
  if (writable) acquireWriteLock(dataDir);

  try {
    // Open through the one shared opener. It picks the SQLCipher-capable build
    // and prepares the connection as the server does — the reason the low-level
    // path may not roll its own: qt_text() on every database (without it raw SQL
    // cannot read inside a compressed text column, and a --write to
    // chat_messages fails outright because the search-index triggers call it,
    // bug 162) and REGEXP on the LLM logs (#503).
    const db = openEncryptedDb(dbPath, pepper, { readonly: !writable, friendlyName: dbFriendlyName, connection: dbConnection });
    try {
      if (repl) {
        await runRepl(db, { dbPath, writable });
        return null;
      }
      return runStatement(db, { showTables, countTable, sql, writable, json });
    } finally {
      db.close();
    }
  } finally {
    if (writable) releaseWriteLock(dataDir);
  }
}

/** `--tables`, `--count` or one SQL statement: print the text, return the data. */
function runStatement(db, { showTables, countTable, sql, writable, json }) {
  const sink = out();
  try {
    if (showTables) {
      const names = tableNames(db);
      if (!json) for (const t of names) sink.line(t);
      return names;
    }
    if (countTable) {
      const row = db.prepare(`SELECT count(*) as count FROM "${countTable}"`).get();
      if (!json) sink.line(String(row.count));
      return { table: countTable, count: row.count };
    }
    const stmt = db.prepare(sql);
    if (stmt.reader) {
      const rows = stmt.all();
      // Compressed text columns arrive as Buffers; print them as text (bug 173).
      // Any other BLOB stays a Buffer: the table shows its size, the envelope
      // a { blob: { bytes } } object.
      decodeCompressedTextInRows(rows);
      if (!json) {
        if (rows.length === 0) sink.line('(no results)');
        else sink.table(rows);
      }
      return rows;
    }
    const info = stmt.run();
    if (!json) sink.line(`Changes: ${info.changes}`);
    return { changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) };
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw sqlError(err, { writable, sql });
  }
}

module.exports = { handlers: { raw }, options };
