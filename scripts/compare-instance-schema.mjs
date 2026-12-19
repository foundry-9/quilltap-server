#!/usr/bin/env node
/**
 * Compares the schema of an instance's three databases with the schema a new
 * instance is created at (migrations/bootstrap/current-schema.generated.json).
 *
 * For an instance that has just been upgraded: anything it has that a new
 * instance does not (a table or index a migration should have dropped), lacks
 * (a migration that did not run, or a repository not yet used), or holds with
 * other columns is printed. A table whose columns are the same but stand in
 * another order (an old instance added them in the order its releases did) is
 * counted and not listed: `--order` lists those too. Every instance should end
 * at one schema, whatever release created it.
 *
 * It reads through the checkout's CLI (`quilltap db sql`, read-only, safe
 * beside a running server) and writes nothing. Names and statements only: no
 * row of the instance is read.
 *
 *   node scripts/compare-instance-schema.mjs --data-dir <instance root>
 *   node scripts/compare-instance-schema.mjs --instance <name> [--passphrase-file <path>]
 *   ... --json      the differences as JSON
 *   ... --order     also list the tables that differ only in column order
 *
 * Exit 0 when the schemas match, 1 when they differ, 2 when a database could
 * not be read.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = 'migrations/bootstrap/current-schema.generated.json';
const CLI = path.join(ROOT, 'packages/quilltap/bin/quilltap.js');

/** Snapshot key, the CLI's name for the database, and the label printed. */
const DATABASES = [
  { key: 'main', cli: 'main', label: 'main' },
  { key: 'mountIndex', cli: 'mounts', label: 'mount-index' },
  { key: 'llmLogs', cli: 'logs', label: 'llm-logs' },
];
/** The runner's own tables, which the snapshot leaves out of the main database. */
const LEDGER_TABLES = new Set(['migrations_state', 'migrations_metadata']);
const FTS_SHADOW_SUFFIXES = ['_data', '_idx', '_content', '_docsize', '_config'];

const args = process.argv.slice(2);
const json = args.includes('--json');
const showOrder = args.includes('--order');
const require = createRequire(import.meta.url);
const passthrough = [];
for (const flag of ['--data-dir', '-d', '--instance', '-i', '--passphrase-file']) {
  const at = args.indexOf(flag);
  if (at !== -1 && args[at + 1]) passthrough.push(flag, args[at + 1]);
}
if (passthrough.length === 0) {
  console.error('usage: node scripts/compare-instance-schema.mjs --data-dir <instance root> | --instance <name> [--json]');
  process.exit(2);
}

function query(database, sql) {
  let out;
  try {
    out = execFileSync(
      process.execPath,
      [CLI, 'db', 'sql', sql, '--database', database, '--json', '--read-only', '--no-input', ...passthrough],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (error) {
    throw new Error((error.stdout || error.stderr || error.message).toString().trim().slice(0, 600));
  }
  const parsed = JSON.parse(out);
  const data = parsed.data ?? parsed;
  const rows = Array.isArray(data) ? data : data.rows;
  if (!Array.isArray(rows)) throw new Error(`unexpected answer from the CLI: ${out.slice(0, 200)}`);
  return rows;
}

/** The instance's objects as `type name` → statement, read as the snapshot's generator reads them. */
function instanceObjects(database, isMain) {
  const rows = query(database, 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid');
  const shadow = new Set();
  for (const row of rows) {
    if (row.type === 'table' && /^CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql ?? '')) {
      for (const suffix of FTS_SHADOW_SUFFIXES) shadow.add(`${row.name}${suffix}`);
    }
  }
  const objects = new Map();
  for (const row of rows) {
    if (!row.sql) continue;
    if (row.name.startsWith('sqlite_') || row.tbl_name.startsWith('sqlite_')) continue;
    if (shadow.has(row.tbl_name)) continue;
    if (isMain && LEDGER_TABLES.has(row.tbl_name)) continue;
    objects.set(`${row.type} ${row.name}`, row.sql);
  }
  const version = query(database, 'PRAGMA user_version')[0];
  return { objects, userVersion: Number(Object.values(version ?? {})[0]) || 0 };
}

/** `PRAGMA table_xinfo` rows as name → what the column is, position left out. */
function columnsOf(rows) {
  return new Map(
    rows.map((c) => [c.name, JSON.stringify([String(c.type).toUpperCase(), c.notnull, c.dflt_value, c.pk, c.hidden])]),
  );
}

/**
 * How a table held under another statement differs from the snapshot's: the
 * columns added, missing and changed, or null when only their order (or the
 * statement's spelling) differs. The snapshot's table is created in memory to
 * be asked the same question as the instance's.
 */
function columnDifference(database, table, expectedSql) {
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  const memory = new Database(':memory:');
  let expected;
  try {
    memory.exec(expectedSql);
    expected = columnsOf(memory.prepare(`PRAGMA table_xinfo("${table}")`).all());
  } finally {
    memory.close();
  }
  const found = columnsOf(query(database, `PRAGMA table_xinfo("${table}")`));
  const parts = [];
  for (const name of found.keys()) if (!expected.has(name)) parts.push(`+${name}`);
  for (const name of expected.keys()) if (!found.has(name)) parts.push(`-${name}`);
  for (const [name, shape] of found) {
    if (expected.has(name) && expected.get(name) !== shape) parts.push(`~${name} ${shape} (new: ${expected.get(name)})`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

const snapshot = JSON.parse(readFileSync(path.join(ROOT, SNAPSHOT), 'utf8'));
const differences = [];
let unreadable = false;

for (const { key, cli, label } of DATABASES) {
  const expected = new Map(snapshot.databases[key].objects.map((o) => [`${o.type} ${o.name}`, o.sql]));
  let found;
  try {
    found = instanceObjects(cli, key === 'main');
  } catch (error) {
    unreadable = true;
    differences.push({ database: label, kind: 'unreadable', name: '', detail: error.message });
    continue;
  }
  for (const [name, sql] of found.objects) {
    if (!expected.has(name)) differences.push({ database: label, kind: 'extra', name, detail: sql });
    else if (expected.get(name) !== sql) {
      const [type, objectName] = name.split(' ');
      const isPlainTable = type === 'table' && !/^CREATE\s+VIRTUAL/i.test(sql);
      const columns = isPlainTable ? columnDifference(cli, objectName, expected.get(name)) : undefined;
      if (isPlainTable && columns === null) {
        differences.push({ database: label, kind: 'order', name, detail: sql, expected: expected.get(name) });
      } else {
        differences.push({ database: label, kind: 'different', name, columns, detail: sql, expected: expected.get(name) });
      }
    }
  }
  for (const [name, sql] of expected) {
    if (!found.objects.has(name)) differences.push({ database: label, kind: 'missing', name, detail: sql });
  }
  if (found.userVersion !== snapshot.databases[key].userVersion) {
    differences.push({
      database: label,
      kind: 'different',
      name: 'user_version',
      detail: String(found.userVersion),
      expected: String(snapshot.databases[key].userVersion),
    });
  }
}

// A table with the same columns in another order holds the same data; it is
// reported, and is not a difference the exit code counts.
const real = differences.filter((d) => d.kind !== 'order');
const reordered = differences.filter((d) => d.kind === 'order');
const orderNote =
  reordered.length > 0
    ? ` ${reordered.length} table(s) hold the same columns in another order${showOrder ? '' : ' (--order lists them)'}.`
    : '';

if (json) {
  console.log(JSON.stringify({ matches: real.length === 0, differences: real, columnOrderOnly: reordered.map((d) => `${d.database} ${d.name}`) }, null, 2));
} else if (real.length === 0) {
  console.log(`compare-instance-schema: all three databases are at the schema a new instance is created at.${orderNote}`);
  if (showOrder) for (const d of reordered) console.log(`  ${d.database}  ${d.name}`);
} else {
  const explain = {
    extra: 'the instance has it, a new instance does not',
    missing: 'a new instance has it, the instance does not',
    different: 'other columns, or another statement',
    unreadable: 'could not be read',
  };
  for (const kind of ['unreadable', 'extra', 'missing', 'different']) {
    const of = real.filter((d) => d.kind === kind);
    if (of.length === 0) continue;
    console.log(`\n${kind} (${explain[kind]}): ${of.length}`);
    for (const d of of) {
      console.log(`  ${d.database}  ${d.name}`);
      if (kind === 'different' && d.columns) console.log(`    columns: ${d.columns}`);
      else if (kind === 'different') console.log(`    instance: ${d.detail}\n    new:      ${d.expected}`);
      if (kind === 'unreadable') console.log(`    ${d.detail}`);
    }
  }
  if (showOrder) for (const d of reordered) console.log(`\norder  ${d.database}  ${d.name}`);
  console.log(`\ncompare-instance-schema: ${real.length} difference(s) from ${SNAPSHOT}.${orderNote}`);
}
process.exit(unreadable ? 2 : real.length === 0 ? 0 : 1);
