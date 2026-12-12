'use strict';

/**
 * `quilltap status` and `quilltap doctor` (spec 4.17 CLI surface, §5.8).
 *
 * `status` says which instance a command line addresses, what its lock says,
 * and whether a server answers for it, and exits 0 whatever it finds: it is
 * the question "is a server running for this instance?", not a check.
 *
 * `doctor` runs a fixed list of checks, each `{ id, status: ok|info|warn|fail|skip,
 * message, hint }`, and fails with PROBLEMS_FOUND (exit 8) when any check
 * fails, the report as the error's details (as `db integrity` does). Neither
 * changes anything: the databases are opened read-only, the server is only
 * asked its status, and nothing is prompted for under --no-input.
 */

const fs = require('fs');
const path = require('path');

const { out } = require('./cli/output');
const { CliError } = require('./cli/errors');

/** Below this much free space on the instance's disk, `doctor` warns (§8 item 18). */
const LOW_DISK_BYTES = 1024 * 1024 * 1024;

/** The three databases of an instance, by the file names the server gives them. */
const DATABASES = [
  { id: 'main', file: 'quilltap.db', open: 'openMainDb' },
  { id: 'llm-logs', file: 'quilltap-llm-logs.db', open: 'openLlmLogsDb' },
  { id: 'mount-index', file: 'quilltap-mount-index.db', open: 'openMountIndexDb' },
];

function cliVersion() {
  return require('./cli/help').version();
}

/** The instance part of the result: its name, its folder and how it was chosen. */
function instanceView(resolved) {
  return { name: resolved.instanceName || null, dataDir: resolved.root, source: resolved.source };
}

/** The lock as `status` reports it, from `getLockStatus`. */
function lockView(lockStatus) {
  const rec = lockStatus.lock || null;
  const beat = rec && rec.lastHeartbeat ? Date.parse(rec.lastHeartbeat) : NaN;
  return {
    state: lockStatus.state,
    pid: rec && Number.isInteger(rec.pid) ? rec.pid : null,
    port: rec && Number.isInteger(rec.port) ? rec.port : null,
    startedAt: rec && typeof rec.startedAt === 'string' ? rec.startedAt : null,
    heartbeatAgeSeconds: Number.isFinite(beat) ? Math.max(0, Math.round((Date.now() - beat) / 1000)) : null,
    environment: rec && typeof rec.environment === 'string' ? rec.environment : null,
    reason: lockStatus.reason || null,
  };
}

/** The server part of the result, from `describeServer`; null when none was found. */
function serverView(described) {
  if (!described) return null;
  return {
    url: described.url,
    source: described.source,
    reachable: described.reachable,
    identity: described.identity,
    version: described.version,
    uptimeSeconds: described.uptimeSeconds,
    ready: described.ready,
    locked: described.locked,
    problem: described.problem ? { code: described.problem.code, message: described.problem.message } : null,
  };
}

/** "2h 3m", "45s" */
function duration(seconds) {
  if (seconds === null || seconds === undefined) return '?';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

// ---------- status ----------

/**
 * `data`: `{ instance: { name, dataDir, source }, lock: { state, pid, port,
 * startedAt, heartbeatAgeSeconds, environment, reason }, server: { url,
 * source, reachable, identity, version, uptimeSeconds, ready, locked,
 * problem } | null, cli: { version } }`. Exits 0 whatever the state.
 */
async function status(input, ctx) {
  const { getLockStatus } = require('./lock-helpers');
  const { describeServer } = require('./cli/server-client');
  const resolved = ctx.instance();
  const lock = lockView(getLockStatus(resolved.dataDir));
  const described = await describeServer(ctx.globals, resolved);
  if (described && described.warning) ctx.out.warn(described.warning.code, described.warning.message, { text: false });
  const data = {
    instance: instanceView(resolved),
    lock,
    server: serverView(described),
    cli: { version: cliVersion() },
  };
  if (!ctx.out.json) renderStatus(data);
  return data;
}

function renderStatus(data) {
  const o = out();
  const C = o.palette('stdout');
  const { instance, lock, server, cli } = data;
  o.line(`${C.bold}Instance${C.reset}  ${instance.name || '(unregistered)'}  ${C.dim}${instance.dataDir} [${instance.source}]${C.reset}`);
  const lockState = { active: `${C.green}ACTIVE${C.reset}`, stale: `${C.yellow}STALE${C.reset}`, suspect: `${C.yellow}SUSPECT${C.reset}`, corrupt: `${C.red}CORRUPT${C.reset}`, absent: 'none' }[lock.state] || lock.state;
  const lockFacts = lock.state === 'absent' || lock.state === 'corrupt'
    ? ''
    : `  process ${lock.pid}${lock.port ? `, port ${lock.port}` : ''}, started ${lock.startedAt}` +
      `${lock.heartbeatAgeSeconds !== null ? `, heartbeat ${duration(lock.heartbeatAgeSeconds)} ago` : ''}` +
      `${lock.environment ? ` (${lock.environment})` : ''}`;
  o.line(`${C.bold}Lock${C.reset}      ${lockState}${lockFacts}`);
  if (!server) {
    o.line(`${C.bold}Server${C.reset}    not running`);
  } else if (!server.reachable) {
    o.line(`${C.bold}Server${C.reset}    ${server.url}  ${C.red}no answer${C.reset}`);
  } else {
    const identity = {
      confirmed: `${C.green}holds this instance${C.reset}`,
      unsupported: `${C.yellow}identity not checked (an older server)${C.reset}`,
      unchecked: `${C.yellow}identity not checked${C.reset}`,
      'wrong-instance': `${C.red}NOT this instance's server${C.reset}`,
      locked: `${C.yellow}locked: waiting for its passphrase${C.reset}`,
    }[server.identity] || `${C.red}${server.problem ? server.problem.message : 'not a Quilltap server'}${C.reset}`;
    const facts = server.version ? `  Quilltap ${server.version}, up ${duration(server.uptimeSeconds)}${server.ready === false ? ', starting' : ''}` : '';
    o.line(`${C.bold}Server${C.reset}    ${server.url}  ${identity}${facts}`);
  }
  o.line(`${C.bold}CLI${C.reset}       ${cli.version}`);
}

// ---------- doctor ----------

function check(id, statusValue, message, hint = null) {
  return { id, status: statusValue, message, hint };
}

function nodeCheck(nodeVersion = process.versions.node) {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const wanted = (pkg.engines && pkg.engines.node) || '>=24.0.0';
  const min = Number((/(\d+)/.exec(wanted) || [0, 0])[1]);
  const have = Number(nodeVersion.split('.')[0]);
  return have >= min
    ? check('node', 'ok', `Node ${nodeVersion} (Quilltap needs ${wanted}).`)
    : check('node', 'fail', `Node ${nodeVersion} is older than Quilltap needs (${wanted}).`, `Install Node ${min} or newer.`);
}

function instanceCheck(ctx, state) {
  let resolved;
  try {
    resolved = ctx.instance();
  } catch (err) {
    return check('instance', 'fail', err.message, err.hint || 'Name an instance with --instance or --data-dir; "quilltap instances list" lists them.');
  }
  const how = {
    'instance-flag': 'named by --instance',
    'data-dir-flag': 'named by --data-dir',
    environment: 'from QUILLTAP_DATA_DIR',
    'registered-default': 'the registered default instance',
    'platform-default': 'the platform default folder',
  }[resolved.source] || resolved.source;
  const label = resolved.instanceName ? `"${resolved.instanceName}"` : `at ${resolved.root}`;
  if (!fs.existsSync(resolved.dataDir)) {
    return check('instance', 'fail', `Instance ${label} (${how}) has no data directory at ${resolved.dataDir}.`, 'Check the name or path; the server creates the folder at its first start.');
  }
  state.resolved = resolved;
  return check('instance', 'ok', `Instance ${label}${resolved.instanceName ? ` at ${resolved.root}` : ''} (${how}).`);
}

function nativeDriverCheck(state) {
  const { checkDatabaseNativeModule } = require('./native-modules');
  const r = checkDatabaseNativeModule();
  state.driverOk = r.ok;
  return r.ok
    ? check('native-driver', 'ok', 'The SQLite driver loads.')
    : check('native-driver', 'fail', `The SQLite driver does not load: ${r.message}`, r.hint);
}

async function keyCheck(state) {
  if (!state.resolved) return check('key', 'skip', 'No instance to check.');
  const { readDbKeyFile } = require('./dbkey');
  const { loadDbKey } = require('./db-helpers');
  const anyDatabase = DATABASES.some((d) => fs.existsSync(path.join(state.resolved.dataDir, d.file)));
  let keyFile;
  try {
    keyFile = readDbKeyFile(state.resolved.dataDir);
  } catch (err) {
    return check('key', 'fail', `The .dbkey file cannot be read: ${err.message}`, '"quilltap instances restore-key" rebuilds a damaged key file.');
  }
  if (!keyFile) {
    state.pepper = null;
    state.keyOk = true;
    return anyDatabase
      ? check('key', 'warn', 'There is no .dbkey file; the databases open only if they are not encrypted.', 'If the instance was encrypted, restore its .dbkey from a backup ("quilltap instances restore-key").')
      : check('key', 'ok', 'No .dbkey file yet; the server writes one at its first start.');
  }
  try {
    state.pepper = await loadDbKey(state.resolved.dataDir, state.resolved.passphrase);
    state.keyOk = true;
    return check('key', 'ok', 'The .dbkey file opens.');
  } catch (err) {
    if (err instanceof CliError && err.code === 'INPUT_REQUIRED') {
      return check('key', 'skip', 'The .dbkey file needs a passphrase, and none was given.', 'Pass --passphrase-file <path>, or set QUILLTAP_DB_PASSPHRASE.');
    }
    return check('key', 'fail', `The .dbkey file does not open: ${err.message}`, 'Check the passphrase; "quilltap instances restore-key" rebuilds a lost key file.');
  }
}

function databasesCheck(state) {
  if (!state.resolved || !state.keyOk || !state.driverOk) return check('databases', 'skip', 'Needs the instance, its key and the SQLite driver.');
  const helpers = require('./db-helpers');
  const present = DATABASES.filter((d) => fs.existsSync(path.join(state.resolved.dataDir, d.file)));
  if (present.length === 0) {
    return check('databases', 'warn', 'The instance has no databases yet.', 'They are created when the server first starts on it.');
  }
  const failures = [];
  const opened = [];
  for (const d of DATABASES) {
    if (!present.includes(d)) {
      failures.push(`${d.file} is missing`);
      continue;
    }
    let db = null;
    try {
      db = helpers[d.open](state.resolved.dataDir, state.pepper, { readonly: true });
      const n = db.prepare('SELECT count(*) AS n FROM sqlite_master').get().n;
      opened.push(`${d.id} (${n} schema objects)`);
      if (d.id === 'main') readMainFacts(db, state);
    } catch (err) {
      failures.push(`${d.file}: ${err.message.split('\n')[0]}`);
    } finally {
      if (db) db.close();
    }
  }
  return failures.length
    ? check('databases', 'fail', `${failures.join('; ')}.`, 'For the full check run "quilltap db integrity".')
    : check('databases', 'ok', `All three open: ${opened.join(', ')}.`, 'For the full check run "quilltap db integrity".');
}

/** What the version and migration checks need from the main database, read while it is open. */
function readMainFacts(db, state) {
  try {
    const row = db.prepare("SELECT value FROM instance_settings WHERE key = 'highest_app_version'").get();
    state.highestAppVersion = row ? String(row.value) : null;
  } catch {
    state.highestAppVersion = null;
  }
  const { migrationState } = require('./migrations-commands');
  state.pendingMigrations = migrationState(db).pending;
}

function lockCheck(state) {
  if (!state.resolved) return check('lock', 'skip', 'No instance to check.');
  const { getLockStatus } = require('./lock-helpers');
  const lock = getLockStatus(state.resolved.dataDir);
  state.lock = lock;
  switch (lock.state) {
    case 'absent': return check('lock', 'ok', 'No lock: no server is running on this instance.');
    case 'active': return check('lock', 'ok', `Held: ${lock.reason}.`);
    case 'stale': return check('lock', 'warn', `The lock is stale: ${lock.reason}.`, 'The next start claims it by itself; "quilltap lock clean" removes it now.');
    case 'suspect': return check('lock', 'warn', `The lock looks suspect: ${lock.reason}.`, 'Check "quilltap lock status" before starting a server.');
    default: return check('lock', 'fail', 'The lock file cannot be read.', 'Check "quilltap lock status"; "quilltap lock clean" removes a damaged lock once it has settled.');
  }
}

async function serverCheck(ctx, state) {
  if (!state.resolved) return check('server', 'skip', 'No instance to check.');
  const { describeServer } = require('./cli/server-client');
  const described = await describeServer(ctx.globals, state.resolved);
  state.server = described;
  if (!described) {
    if (state.lock && state.lock.state === 'active') {
      return check('server', 'fail', 'A live process holds the lock, but the lock records no port to reach it on.', 'Pass --port or --server-url for its server.');
    }
    return check('server', 'skip', 'No server is running for this instance.');
  }
  if (described.problem) return check('server', 'fail', described.problem.message, described.problem.hint || null);
  if (described.identity === 'confirmed') {
    return check('server', 'ok', `${described.url} answers and holds this instance${described.version ? ` (Quilltap ${described.version})` : ''}.`);
  }
  return check('server', 'warn', described.warning ? described.warning.message : `${described.url} answers; its identity was not checked.`);
}

function versionsCheck(state) {
  const { compareVersions } = require('./db-helpers').cliCore();
  const mine = cliVersion();
  const notes = [];
  let level = 'ok';
  if (state.highestAppVersion) {
    if (compareVersions(state.highestAppVersion, mine) > 0) {
      level = 'warn';
      notes.push(`the instance has been opened by Quilltap ${state.highestAppVersion}, newer than this CLI (${mine})`);
    } else {
      notes.push(`instance ${state.highestAppVersion}, CLI ${mine}`);
    }
  } else {
    notes.push(`CLI ${mine}; the instance records no version`);
  }
  const serverVersion = state.server && state.server.version;
  if (serverVersion && serverVersion !== mine) {
    level = 'warn';
    notes.push(`the running server is Quilltap ${serverVersion}`);
  } else if (serverVersion) {
    notes.push(`server ${serverVersion}`);
  }
  const text = notes.join('; ');
  return check('versions', level, `${text.charAt(0).toUpperCase()}${text.slice(1)}.`,
    level === 'warn' ? 'Update the CLI ("npm install -g quilltap") to match the newest Quilltap that has used this instance.' : null);
}

function migrationsCheck(state) {
  if (!state.pendingMigrations) return check('migrations', 'skip', 'Needs the main database.');
  const n = state.pendingMigrations.length;
  return n === 0
    ? check('migrations', 'ok', 'Every migration this CLI knows is recorded as applied.')
    : check('migrations', 'info', `${n} migration${n === 1 ? ' is' : 's are'} not recorded as applied.`,
      'Some may have been checked at a server start and had nothing to do; those stay unrecorded. Any with work to do runs at the next start. "quilltap migrations pending" lists them.');
}

function cloudFilesCheck(state, { platform = process.platform, stat = fs.statSync } = {}) {
  const { isDatalessStat, isDetectionSupported } = require('./file-verify-commands');
  if (!isDetectionSupported(platform)) return check('cloud-files', 'skip', 'Only macOS reports evicted cloud files.');
  if (!state.resolved) return check('cloud-files', 'skip', 'No instance to check.');
  const evicted = [];
  for (const d of DATABASES) {
    const p = path.join(state.resolved.dataDir, d.file);
    try {
      if (isDatalessStat(stat(p), platform)) evicted.push(d.file);
    } catch { /* absent: the databases check says so */ }
  }
  return evicted.length
    ? check('cloud-files', 'fail', `Evicted to the cloud (not on this disk): ${evicted.join(', ')}.`, 'Run "quilltap file-verify" to bring them back before starting the server.')
    : check('cloud-files', 'ok', 'The database files are on this disk.');
}

function diskCheck(state, { statfs = fs.statfsSync } = {}) {
  if (!state.resolved) return check('disk', 'skip', 'No instance to check.');
  let free;
  try {
    const s = statfs(state.resolved.dataDir);
    free = s.bavail * s.bsize;
  } catch (err) {
    return check('disk', 'skip', `Free space cannot be read: ${err.message}`);
  }
  const gib = (free / (1024 * 1024 * 1024)).toFixed(1);
  return free < LOW_DISK_BYTES
    ? check('disk', 'warn', `Only ${gib} GiB free on the instance's disk.`, 'A first-run download and "quilltap db backup" each need room; free some space.')
    : check('disk', 'ok', `${gib} GiB free on the instance's disk.`);
}

/**
 * `data`: `{ checks: [{ id, status, message, hint }], summary: { ok, info,
 * warn, fail, skip } }`. Any failed check is PROBLEMS_FOUND (exit 8), with that
 * report as the error's details.
 */
async function doctor(input, ctx) {
  const state = {};
  const checks = [];
  checks.push(nodeCheck());
  checks.push(instanceCheck(ctx, state));
  checks.push(nativeDriverCheck(state));
  checks.push(await keyCheck(state));
  checks.push(databasesCheck(state));
  checks.push(lockCheck(state));
  checks.push(await serverCheck(ctx, state));
  checks.push(versionsCheck(state));
  checks.push(migrationsCheck(state));
  checks.push(cloudFilesCheck(state));
  checks.push(diskCheck(state));

  const summary = { ok: 0, info: 0, warn: 0, fail: 0, skip: 0 };
  for (const c of checks) summary[c.status]++;
  const report = { checks, summary };
  if (!ctx.out.json) renderDoctor(report);
  if (summary.fail > 0) {
    throw new CliError('PROBLEMS_FOUND', `${summary.fail} check${summary.fail === 1 ? '' : 's'} failed.`, { details: report });
  }
  return report;
}

function renderDoctor(report) {
  const o = out();
  const C = o.palette('stdout');
  const mark = { ok: `${C.green}ok  ${C.reset}`, info: `${C.cyan}info${C.reset}`, warn: `${C.yellow}warn${C.reset}`, fail: `${C.red}FAIL${C.reset}`, skip: `${C.dim}skip${C.reset}` };
  for (const c of report.checks) {
    o.line(`${mark[c.status]}  ${c.id.padEnd(13)} ${c.message}`);
    if (c.hint && c.status !== 'ok') o.line(`${''.padEnd(19)} ${C.dim}${c.hint}${C.reset}`);
  }
  const s = report.summary;
  o.line('');
  o.line(`${s.ok} ok, ${s.info} info, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed, ${s.skip} skipped.`);
}

module.exports = {
  handlers: { status, doctor },
  // The checks one by one, for their tests.
  checks: {
    nodeCheck, instanceCheck, nativeDriverCheck, keyCheck, databasesCheck, lockCheck,
    serverCheck, versionsCheck, migrationsCheck, cloudFilesCheck, diskCheck,
  },
};
