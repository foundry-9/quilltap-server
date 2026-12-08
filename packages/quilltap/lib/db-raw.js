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
    asJson: Boolean(flags.json),
  };
}

async function raw(input, ctx) {
  const {
    useLlmLogs, useMountPoints, showTables, countTable, repl, writable, sql,
    lockStatus, lockClean, lockOverride, asJson,
  } = options(input);

  // Nothing to do: the help, before any instance or key is touched.
  if (!showTables && !countTable && !repl && !sql && !lockStatus && !lockClean && !lockOverride) {
    const { renderHelp } = require('./cli/help');
    console.log(renderHelp(['db']));
    return;
  }

  let legacyResolved;
  try {
    legacyResolved = ctx.instance();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
  printDefaultInstanceHint(legacyResolved);
  const dataDir = legacyResolved.dataDir;
  const passphrase = legacyResolved.passphrase;

  // ---- Instance lock commands (no database open required) ----
  if (lockStatus || lockClean || lockOverride) {
    handleLockCommand(dataDir, { lockStatus, lockClean, lockOverride });
    return;
  }

  if (useLlmLogs && useMountPoints) {
    console.error('Error: --llm-logs and --mount-points are mutually exclusive');
    process.exit(1);
  }

  let dbFilename;
  let dbFriendlyName;
  let dbConnection;
  if (useLlmLogs) { dbFilename = 'quilltap-llm-logs.db'; dbFriendlyName = 'LLM logs database'; dbConnection = 'llm-logs'; }
  else if (useMountPoints) { dbFilename = 'quilltap-mount-index.db'; dbFriendlyName = 'mount index database'; dbConnection = 'mount-index'; }
  else { dbFilename = 'quilltap.db'; dbFriendlyName = 'main database'; dbConnection = 'main'; }
  const dbPath = path.join(dataDir, dbFilename);

  if (!fs.existsSync(dbPath)) {
    console.error(`Database not found: ${dbPath}`);
    process.exit(1);
  }

  // Load encryption key
  let pepper;
  try {
    pepper = await loadDbKey(dataDir, passphrase);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  // Read-write opens (`--write`, optionally with `--repl`) must claim the
  // instance lock first so a server starting mid-operation refuses to run.
  // Refuses (no override) if a live instance already holds it.
  if (writable) {
    const { acquireWriteLock } = require('./lock-helpers');
    try {
      acquireWriteLock(dataDir);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  }

  // Open through the one shared opener. It picks the SQLCipher-capable build
  // and prepares the connection as the server does — the reason the low-level
  // path may not roll its own: qt_text() on every database (without it raw SQL
  // cannot read inside a compressed text column, and a --write to
  // chat_messages fails outright because the search-index triggers call it,
  // bug 162) and REGEXP on the LLM logs (#503).
  let db;
  try {
    db = openEncryptedDb(dbPath, pepper, { readonly: !writable, friendlyName: dbFriendlyName, connection: dbConnection });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  try {
    if (showTables) {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
      if (asJson) console.log(JSON.stringify(tables.map(t => t.name), null, 2));
      else for (const t of tables) console.log(t.name);
    } else if (countTable) {
      const row = db.prepare(`SELECT count(*) as count FROM "${countTable}"`).get();
      if (asJson) console.log(JSON.stringify({ table: countTable, count: row.count }, null, 2));
      else console.log(String(row.count));
    } else if (sql) {
      const stmt = db.prepare(sql);
      if (stmt.reader) {
        const rows = stmt.all();
        // Compressed text columns arrive as Buffers; print them as text (bug 173).
        decodeCompressedTextInRows(rows);
        if (asJson) {
          console.log(JSON.stringify(rows, null, 2));
        } else if (rows.length === 0) {
          console.log('(no results)');
        } else {
          console.table(rows);
        }
      } else {
        const info = stmt.run();
        if (asJson) console.log(JSON.stringify({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) }, null, 2));
        else console.log(`Changes: ${info.changes}`);
      }
    } else if (repl) {
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'quilltap> ' });
      console.log(`Connected to ${dbPath}${writable ? '  (read-write — instance lock held)' : '  (read-only)'}`);
      console.log('Type .tables, .schema <table>, .cols <table>, .find <text>, or SQL. Ctrl+D to exit.\n');
      rl.prompt();
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) { rl.prompt(); return; }
        try {
          if (trimmed === '.tables') {
            const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
            for (const t of tables) console.log(t.name);
          } else if (trimmed.startsWith('.schema')) {
            const table = trimmed.split(/\s+/)[1];
            if (!table) { console.log('Usage: .schema <table>'); }
            else {
              const row = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table);
              console.log(row ? row.sql : `Table '${table}' not found`);
            }
          } else if (trimmed.startsWith('.cols')) {
            const table = trimmed.split(/\s+/)[1];
            if (!table) { console.log('Usage: .cols <table>'); }
            else {
              const cols = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all();
              if (cols.length === 0) console.log(`Table '${table}' not found`);
              else console.table(cols.map(c => ({
                name: c.name, type: c.type,
                notNull: c.notnull ? 'NOT NULL' : '',
                default: c.dflt_value === null ? '' : c.dflt_value,
                pk: c.pk ? 'pk' : '',
              })));
            }
          } else if (trimmed.startsWith('.find')) {
            const needle = trimmed.slice(5).trim();
            if (!needle) { console.log('Usage: .find <text>'); }
            else {
              const lc = needle.toLowerCase();
              const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
              const matches = [];
              for (const t of tables) {
                const tableHit = t.toLowerCase().includes(lc);
                const cols = db.prepare(`PRAGMA table_info("${t.replace(/"/g, '""')}")`).all();
                const colHits = cols.filter(c => c.name.toLowerCase().includes(lc)).map(c => c.name);
                if (tableHit || colHits.length) matches.push({ table: t, tableMatch: tableHit, columns: colHits });
              }
              if (matches.length === 0) console.log(`No tables or columns matching '${needle}'`);
              else for (const m of matches) {
                const flag = m.tableMatch ? '*' : ' ';
                console.log(`${flag} ${m.table}${m.columns.length ? '  ' + m.columns.map(c => '.' + c).join(', ') : ''}`);
              }
            }
          } else {
            const stmt = db.prepare(trimmed);
            if (stmt.reader) {
              const rows = stmt.all();
              decodeCompressedTextInRows(rows);
              if (rows.length === 0) console.log('(no results)');
              else console.table(rows);
            } else {
              const info = stmt.run();
              console.log(`Changes: ${info.changes}`);
            }
          }
        } catch (err) {
          console.error(`Error: ${err.message}`);
          if (!writable && /readonly|read-only/i.test(err.message)) {
            console.error('This REPL is read-only. Exit and re-run as `quilltap db --repl --write` to make changes.');
          }
        }
        rl.prompt();
      });
      rl.on('close', () => {
        db.close();
        if (writable) {
          const { releaseWriteLock } = require('./lock-helpers');
          releaseWriteLock(dataDir);
        }
        process.exit(0);
      });
      return; // Don't close db yet — REPL is interactive
    }
  } catch (err) {
    if (!writable && /readonly|read-only/i.test(err.message)) {
      console.error('This database was opened read-only, so it cannot be modified.');
      console.error('Re-run with --write to make changes — it claims the instance lock while it runs');
      console.error('and refuses if another Quilltap instance is using the database. For example:');
      console.error(`  quilltap db --write ${sql ? JSON.stringify(sql) : '"UPDATE ..."'}`);
    } else {
      console.error(`Error: ${err.message}`);
    }
    process.exitCode = 1;
  } finally {
    if (!repl) db.close();
    if (writable && !repl) {
      const { releaseWriteLock } = require('./lock-helpers');
      releaseWriteLock(dataDir);
    }
  }
}

module.exports = { handlers: { raw }, options };
