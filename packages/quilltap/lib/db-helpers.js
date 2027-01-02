'use strict';

const path = require('path');
const fs = require('fs');
const { CliError } = require('./cli/errors');

// The server's own modules for what the CLI shares with it (`lib/cli-core/`,
// bundled into cli-core.generated.js by scripts/build-cli-core.mjs). Required
// on first use, so a command that opens no database loads none of it.
function cliCore() {
  return require('./cli-core.generated');
}

const CTRL_C = String.fromCharCode(3);
const CTRL_D = String.fromCharCode(4);
const DEL = String.fromCharCode(0x7F);

// Docker, as the CLI sees it: DOCKER_CONTAINER or /.dockerenv, the same test as
// the server's (isDockerEnvironment in lib/paths.ts) and its lock-environment
// check. An /app folder is not a marker: ordinary hosts have one too. Inside
// the image the instance is always the bind mount at /app/quilltap, and the
// `quilltap` user has no home folder.
function isDockerContainer() {
  if (process.env.DOCKER_CONTAINER === 'true') return true;
  try {
    return fs.existsSync('/.dockerenv');
  } catch {
    return false;
  }
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// A registered default that cannot be used is reported once per process,
// however many times a command resolves its instance.
const _warnedUnusableDefaults = new Set();
function warnUnusableDefault(resolved) {
  const { name, reason } = resolved.unusableDefault;
  if (_warnedUnusableDefaults.has(name)) return;
  _warnedUnusableDefaults.add(name);
  const oneLine = String(reason).replace(/\s*\n\s*/g, ' ');
  const message = `the registered default instance "${name}" could not be used (${oneLine}); using ${resolved.root} instead.`;
  require('./cli/output').out().warn('UNUSABLE_DEFAULT_INSTANCE', message, { text: `Warning: ${message}` });
}

// The CLI's one door for "which instance": the core's resolveInstanceRoot
// (lib/paths/instance-root.ts, shared with the server) given this process's
// registry, environment, home folder, platform and Docker test. Order, first
// match wins: --data-dir, --instance (both is an error), QUILLTAP_DATA_DIR
// (a leading ~ expanded; ignored inside the Docker image, as the server
// ignores it), the registered default (with `fallbacks: 'all'`), the platform
// default. An Ariel terminal sets QUILLTAP_DATA_DIR, so a bare `quilltap`
// there addresses the instance the terminal belongs to.
//
// `fallbacks`: 'all' for the subcommands, 'no-registered-default' for the
// server start, 'explicit-only' for `instances restore-key`. Commands reach
// this only through lib/cli/dispatch.js (`ctx.instance()`), which passes the
// fallbacks their catalogue entry names.
//
// Returns { root, dataDir, passphrase, instanceName, source,
// usedPlatformDefault, unusableDefault }. A registered default that cannot be
// used (unknown name, unreadable entry, missing folder) prints one warning
// line to stderr and falls through to the platform default.
// `usedPlatformDefault` lets callers offer a "did you forget --instance?" hint.
/**
 * The resolver, with its two refusals as usage errors (exit 2): both
 * --instance and --data-dir, or neither for a command that needs one.
 */
function resolveRoot(input) {
  try {
    return cliCore().resolveInstanceRoot(input);
  } catch (err) {
    if (err && err.name === 'InstanceRootError') {
      const { CliUsageError } = require('./cli/errors');
      throw new CliUsageError(err.code === 'both-flags' ? 'FLAG_CONFLICT' : 'MISSING_ARGUMENT', err.message);
    }
    throw err;
  }
}

function resolveDataDirAndPassphrase({ dataDir, instance, passphrase, fallbacks = 'all' }) {
  const os = require('os');
  const instances = require('./instances');
  const resolved = resolveRoot({
    dataDir: dataDir || undefined,
    instance: instance || undefined,
    fallbacks,
    env: process.env,
    homedir: os.homedir(),
    platform: process.platform,
    inDocker: isDockerContainer(),
    lookupInstance: instances.resolveInstance,
    defaultInstanceName: instances.getDefaultInstance,
    folderExists: isDirectory,
  });
  if (resolved.unusableDefault) warnUnusableDefault(resolved);
  const inst = resolved.instance;
  return {
    root: resolved.root,
    dataDir: resolved.dataDir,
    passphrase: passphrase || (inst && inst.passphrase) || '',
    instanceName: inst ? inst.name : null,
    source: resolved.source,
    usedPlatformDefault: resolved.source === 'platform-default',
    unusableDefault: resolved.unusableDefault || null,
  };
}

// Starting the server: flags only, never the registered default (`quilltap
// start` resolves with `fallbacks: 'no-registered-default'`). The child gets
// QUILLTAP_DATA_DIR only when a flag named the instance, so otherwise the
// server's own rule (its environment, its Docker test) keeps deciding.
// `childDataDir` is that value, or null. `resolved` is what
// resolveDataDirAndPassphrase returned.
function serverStartTarget(resolved) {
  const fromFlag = resolved.source === 'data-dir-flag' || resolved.source === 'instance-flag';
  return {
    root: resolved.root,
    source: resolved.source,
    childDataDir: fromFlag ? resolved.root : null,
  };
}

// Print a one-line stderr hint when the CLI silently fell back to the platform
// default instance but the user has registered alternatives — Sandbox, Novel,
// etc. The hint fires at most once per process so repeated openDb() calls
// inside a single subcommand stay quiet.
let _instanceHintPrinted = false;
function printDefaultInstanceHint(resolved) {
  if (_instanceHintPrinted) return;
  if (!resolved || !resolved.usedPlatformDefault) return;
  // The unusable-default warning has already said where the command went.
  if (resolved.unusableDefault) return;
  if (process.env.QUILLTAP_QUIET_HINTS) return;
  let registered;
  try {
    const { listInstances } = require('./instances');
    registered = listInstances();
  } catch {
    return;
  }
  if (!registered || registered.length === 0) return;
  _instanceHintPrinted = true;
  const names = registered.map((r) => r.name).join(', ');
  require('./cli/output').out().note(
    `Hint: using the default instance (${resolved.dataDir}). ` +
    `Registered: ${names}. Pass --instance <name> to target one. ` +
    `(set QUILLTAP_QUIET_HINTS=1 to silence)`
  );
}

/**
 * Hidden entry of a passphrase (or pepper) on the terminal. Under --no-input,
 * or with stdin not a terminal, nothing is asked: INPUT_REQUIRED (exit 2),
 * through the CLI's question door (lib/cli/input.js).
 */
function promptPassphrase(prompt) {
  return new Promise((resolve, reject) => {
    const readline = require('readline');
    const hint = 'Pass --passphrase-file <path> or set QUILLTAP_DB_PASSPHRASE (for a pepper: ENCRYPTION_MASTER_PEPPER).';
    if (!process.stdin.isTTY) {
      const { CliError } = require('./cli/errors');
      reject(new CliError('INPUT_REQUIRED', `${String(prompt || 'Passphrase').replace(/[:\s]+$/, '')} is needed, and stdin is not a terminal.`, { hint }));
      return;
    }
    try {
      require('./cli/input').requireInput(String(prompt || 'A passphrase').replace(/[:\s]+$/, ''), hint);
    } catch (err) {
      reject(err);
      return;
    }
    const out = require('./cli/output').out();
    out.prompt(prompt || 'Passphrase: ');
    const rl = readline.createInterface({ input: process.stdin, terminal: false });
    process.stdin.setRawMode(true);
    process.stdin.resume();
    let passphrase = '';
    const onData = (ch) => {
      const c = ch.toString();
      if (c === '\n' || c === '\r' || c === CTRL_D) {
        process.stdin.setRawMode(false);
        process.stdin.removeListener('data', onData);
        process.stdin.pause();
        rl.close();
        out.prompt('\n');
        resolve(passphrase);
      } else if (c === CTRL_C) {
        process.stdin.setRawMode(false);
        process.stdin.removeListener('data', onData);
        process.stdin.pause();
        rl.close();
        out.prompt('\n');
        // Ctrl-C at the prompt: die of SIGINT, as the terminal meant.
        process.kill(process.pid, 'SIGINT');
      } else if (c === DEL || c === '\b') {
        if (passphrase.length > 0) {
          passphrase = passphrase.slice(0, -1);
        }
      } else {
        passphrase += c;
      }
    };
    process.stdin.on('data', onData);
  });
}

// Keys loaded once and kept, by data directory: `quilltap mcp` loads its
// instance's key when it starts (so a passphrase problem stops it there) and
// every tool call after that is answered from here, without reading and
// decrypting the key file again.
const pinnedKeys = new Map();

/** Keep `pepper` (null for an instance with no key file) as `dataDir`'s key for the rest of the process. */
function pinDbKey(dataDir, pepper) {
  pinnedKeys.set(dataDir, pepper);
}

async function loadDbKey(dataDir, passphrase) {
  if (pinnedKeys.has(dataDir)) return pinnedKeys.get(dataDir);
  const { INTERNAL_PASSPHRASE, readDbKeyFile, decryptDbKey, tryDecryptDbKey } = require('./dbkey');

  const data = readDbKeyFile(dataDir);
  if (!data) {
    return null;
  }

  const internal = tryDecryptDbKey(data, INTERNAL_PASSPHRASE);
  if (internal !== null) {
    return internal;
  }

  // Internal passphrase failed — need a user passphrase.
  if (!passphrase && process.env.QUILLTAP_DB_PASSPHRASE) {
    passphrase = process.env.QUILLTAP_DB_PASSPHRASE;
  }

  if (!passphrase) {
    passphrase = await promptPassphrase('Database passphrase: ');
    if (!passphrase) {
      throw new CliError('INPUT_REQUIRED', 'No passphrase provided');
    }
  }

  return decryptDbKey(data, passphrase);
}

// Which of the server's connection specs each database is opened with
// (`prepare-connection.ts`): the LLM logs promise REGEXP, and every connection
// carries qt_text.
const CONNECTION_SPECS = {
  main: 'MAIN_DATABASE_CONNECTION',
  'llm-logs': 'LLM_LOGS_CONNECTION',
  'mount-index': 'MOUNT_INDEX_CONNECTION',
};

// Open a Quilltap database and prepare the connection as the server does,
// through the server's own `prepareConnection`: the key first, then qt_text()
// and the database's own SQL functions, then a read of page 1. qt_text() lets
// raw SQL and the repl read inside compressed text columns, and is REQUIRED
// for any --write that touches chat_messages (the message search triggers call
// it). `connection` is 'main', 'llm-logs' or 'mount-index'. The key is the
// pepper given, or none: ENCRYPTION_MASTER_PEPPER in the CLI's own environment
// never decides it.
function openEncryptedDb(dbPath, pepper, { readonly = true, friendlyName = 'database', connection = 'main' } = {}) {
  if (!fs.existsSync(dbPath)) {
    throw new CliError('NOT_FOUND', `${friendlyName} not found: ${dbPath}`);
  }
  const core = cliCore();
  const spec = core[CONNECTION_SPECS[connection]];
  if (!spec) {
    throw new Error(`Unknown database connection '${connection}' (expected one of: ${Object.keys(CONNECTION_SPECS).join(', ')})`);
  }

  let Database;
  try {
    Database = require('better-sqlite3-multiple-ciphers');
  } catch {
    Database = require('better-sqlite3');
  }
  const db = new Database(dbPath, { readonly, fileMustExist: true });

  try {
    core.prepareConnection(db, spec, pepper || null);
  } catch (err) {
    db.close();
    const failure = new CliError('DB_OPEN_FAILED', `Cannot open ${friendlyName}: ${err.message}\n` +
      'The database may be encrypted with a different key, or the .dbkey file may be missing.');
    failure.cause = err;
    throw failure;
  }

  return db;
}

function openMainDb(dataDir, pepper, opts = {}) {
  return openEncryptedDb(path.join(dataDir, 'quilltap.db'), pepper, { ...opts, friendlyName: 'main database', connection: 'main' });
}

function openLlmLogsDb(dataDir, pepper, opts = {}) {
  return openEncryptedDb(path.join(dataDir, 'quilltap-llm-logs.db'), pepper, { ...opts, friendlyName: 'LLM logs database', connection: 'llm-logs' });
}

function openMountIndexDb(dataDir, pepper, opts = {}) {
  return openEncryptedDb(path.join(dataDir, 'quilltap-mount-index.db'), pepper, { ...opts, friendlyName: 'mount index database', connection: 'mount-index' });
}

/**
 * The read-only connections a read command needs, for the dispatcher's
 * context `cli`: the instance resolved (with the default-instance hint), the
 * key loaded, and an opener per database, each read-only (they work beside a
 * running server). The caller closes what it opens.
 */
async function openReadContext(cli) {
  const resolved = cli.instance();
  printDefaultInstanceHint(resolved);
  const pepper = await loadDbKey(resolved.dataDir, resolved.passphrase);
  const { dataDir } = resolved;
  return {
    resolved,
    dataDir,
    pepper,
    openMain: () => openMainDb(dataDir, pepper, { readonly: true }),
    openLogs: () => openLlmLogsDb(dataDir, pepper, { readonly: true }),
    openMounts: () => openMountIndexDb(dataDir, pepper, { readonly: true }),
  };
}

/** The connection `open` gives, or null when that database cannot be opened (an instance without it). */
function tryOpen(open) {
  try {
    return open();
  } catch {
    return null;
  }
}

/** Close a connection, ignoring a failure (it may already be closed). */
function closeQuietly(db) {
  if (!db) return;
  try { db.close(); } catch { /* already closed */ }
}

// ---------- compressed text ----------

/**
 * A stored text value as text: a compressed BLOB decoded, a plain string as it
 * is, NULL as null. The server's `blobToText`; never throws.
 */
function decodeText(value) {
  return cliCore().blobToText(value);
}

/**
 * Decode every compressed-text value in a set of result rows, in place, for
 * printing. Raw SQL (`quilltap db sql "SELECT content …"`, `db repl`) hands BLOBs to
 * `JSON.stringify` / `console.table` as Buffers, which print as
 * `{"type":"Buffer","data":[…]}` and read as data loss (bug 173). Only values
 * carrying the compressed-text header are touched — embedding BLOBs and other
 * binary columns pass through unchanged, as does anything already text
 * (including an explicit `qt_text()`). Returns the number of values decoded.
 */
function decodeCompressedTextInRows(rows) {
  let decoded = 0;
  if (!Array.isArray(rows)) return decoded;
  const { blobToText, isCompressedTextBlob } = cliCore();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const key of Object.keys(row)) {
      if (isCompressedTextBlob(row[key])) {
        row[key] = blobToText(row[key]);
        decoded++;
      }
    }
  }
  return decoded;
}

// ---------- shared name resolvers ----------
// Used by `db` and `memories` (and any future CLI namespace) to turn fuzzy
// user input — a UUID, a name, an alias, a substring — into a concrete row.
// Throws a CliError AMBIGUOUS (exit 4, the matches as candidates) when multiple rows
// match so callers can surface a clean list instead of a stack trace.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ambiguous(kind, rows) {
  const list = rows.slice(0, 10).map(r => `  ${r.id}  ${r.name || r.title || ''}`).join('\n');
  const more = rows.length > 10 ? `\n  … and ${rows.length - 10} more` : '';
  return new CliError('AMBIGUOUS', `Multiple ${kind}s match. Use a UUID or a more specific name:\n${list}${more}`, {
    candidates: rows.map((r) => ({ id: r.id, name: r.name || r.title || null })),
  });
}

// A character vault's `properties.json`, parsed, or null for a missing, empty
// or unparseable file. The 4.6 vault cutover dropped the `aliases` and
// `pronouns` columns from the `characters` table — they live only in the
// per-character vault — so reading them goes through the mount-index DB.
// `mounts` is that handle; `mountPointId` is
// `characters.characterDocumentMountPointId`.
function readVaultProperties(mounts, mountPointId) {
  if (!mounts || !mountPointId) return null;
  const rec = mounts.prepare(
    `SELECT d.content AS content
       FROM doc_mount_file_links l
       JOIN doc_mount_documents d ON d.fileId = l.fileId
      WHERE l.mountPointId = ? AND LOWER(l.relativePath) = 'properties.json'
      LIMIT 1`
  ).get(mountPointId);
  if (!rec || !rec.content) return null;
  try {
    const props = JSON.parse(rec.content);
    return props && typeof props === 'object' && !Array.isArray(props) ? props : null;
  } catch {
    return null;
  }
}

// The `aliases` array of a character vault's `properties.json` (through
// readVaultProperties). Returns [] for a missing/empty/unparseable vault so
// callers can treat the absence of aliases as "no match" rather than an error.
function readVaultAliases(mounts, mountPointId) {
  const props = readVaultProperties(mounts, mountPointId);
  return props && Array.isArray(props.aliases)
    ? props.aliases.filter((a) => typeof a === 'string')
    : [];
}

// Find characters whose vault aliases contain `query` (case-insensitive
// substring). Requires a mount-index DB handle; returns [{ id, name }].
// Scans every vaulted character's `properties.json` — fine for a CLI, and only
// reached on the fuzzy-resolution fallback (a clean name match returns first).
function resolveCharactersByAlias(db, mounts, query) {
  if (!mounts) return [];
  const needle = foldName(query);
  const chars = db.prepare(
    'SELECT id, name, characterDocumentMountPointId AS mp FROM characters WHERE characterDocumentMountPointId IS NOT NULL'
  ).all();
  const matches = [];
  for (const c of chars) {
    const aliases = readVaultAliases(mounts, c.mp);
    if (aliases.some((a) => foldName(a).includes(needle))) {
      matches.push({ id: c.id, name: c.name });
    }
  }
  return matches;
}

// The server's fold for comparing names (`foldName`, lib/utils/fold-name.ts,
// through the core bundle): NFC, trimmed, lower-cased without a locale, so a
// name outside ASCII matches in any case (#561). SQLite's LOWER() folds ASCII
// only.
function foldName(name) {
  return cliCore().foldName(String(name == null ? '' : name));
}

// `rows` whose `field` folds to `query`'s fold (exact), and those whose fold
// contains it (partial), in the order given.
function matchByName(rows, field, query) {
  const needle = foldName(query);
  const exact = [];
  const partial = [];
  for (const row of rows) {
    const folded = foldName(row[field] || '');
    if (folded === needle) exact.push(row);
    if (needle && folded.includes(needle)) partial.push(row);
  }
  return { exact, partial };
}

// Resolve a UUID / name / alias to a single { id, name } row: the id, then a
// name equal under the fold, then a name or a vault alias that contains it.
//
// `openMounts` (optional) is a zero-arg function that returns a mount-index DB
// handle (e.g. `ctx.openMounts`). When supplied, the fuzzy fallback also
// matches against vault-stored aliases; when omitted (or if the mount-index DB
// can't be opened), resolution degrades gracefully to UUID + name only.
function resolveCharacter(db, query, openMounts = null) {
  if (UUID_RE.test(query)) {
    const row = db.prepare('SELECT id, name FROM characters WHERE id = ?').get(query);
    if (!row) throw new CliError('NOT_FOUND', `No character with id ${query}`);
    return row;
  }
  const { exact, partial } = matchByName(db.prepare('SELECT id, name FROM characters ORDER BY name').all(), 'name', query);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw ambiguous('character', exact);
  }

  const candidates = partial;

  // Fold in alias matches from the vault when the caller gave us a way to
  // reach the mount-index DB. Aliases moved into properties.json in 4.6.
  if (openMounts) {
    let mounts = null;
    try {
      mounts = openMounts();
    } catch {
      mounts = null; // mount-index DB absent on this instance — skip aliases
    }
    if (mounts) {
      try {
        const seen = new Set(candidates.map((r) => r.id));
        for (const m of resolveCharactersByAlias(db, mounts, query)) {
          if (!seen.has(m.id)) {
            seen.add(m.id);
            candidates.push(m);
          }
        }
      } finally {
        try { mounts.close(); } catch {}
      }
    }
  }

  if (candidates.length === 0) throw new CliError('NOT_FOUND', `No character matching '${query}'`);
  if (candidates.length > 1) throw ambiguous('character', candidates);
  return candidates[0];
}

// A chat by id, or by a title that contains `query` under the fold (newest
// first); more than one is ambiguous.
function resolveChat(db, query) {
  if (UUID_RE.test(query)) {
    const row = db.prepare('SELECT id, title, chatType, projectId FROM chats WHERE id = ?').get(query);
    if (!row) throw new CliError('NOT_FOUND', `No chat with id ${query}`);
    return row;
  }
  const rows = db.prepare(
    'SELECT id, title, chatType, projectId, lastMessageAt FROM chats ORDER BY lastMessageAt DESC'
  ).all();
  const fuzzy = matchByName(rows, 'title', query).partial;
  if (fuzzy.length === 0) throw new CliError('NOT_FOUND', `No chat matching '${query}'`);
  if (fuzzy.length > 1) throw ambiguous('chat', fuzzy);
  return fuzzy[0];
}

// A project by id, or by a name that contains `query` under the fold; more
// than one is ambiguous.
function resolveProject(db, query) {
  if (UUID_RE.test(query)) {
    const row = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(query);
    if (!row) throw new CliError('NOT_FOUND', `No project with id ${query}`);
    return row;
  }
  const fuzzy = matchByName(db.prepare('SELECT id, name FROM projects ORDER BY name').all(), 'name', query).partial;
  if (fuzzy.length === 0) throw new CliError('NOT_FOUND', `No project matching '${query}'`);
  if (fuzzy.length > 1) throw ambiguous('project', fuzzy);
  return fuzzy[0];
}

/**
 * The document store `spec` names, by the server's own rule: `matchStoreRef`
 * from the core tries the current name (folded by `foldStoreName`, so case
 * outside ASCII and surrounding space do not matter), then the id, then a
 * name the store used to carry (`doc_mount_points.formerNames`, JSON), so an
 * address written before a rename still reaches it.
 *
 * Before any match, two or more stores whose names fold to `spec`'s fold are
 * reported as ambiguous: SQLite's NOCASE index lets "Émile" and "ÉMILE" both
 * exist, and the server would take whichever it met first.
 *
 * Returns `{ store, via }` (`via` is 'name', 'id' or 'former-name'; `store`
 * is the whole row), `{ ambiguous: rows }`, or null when nothing matches. A
 * malformed former-names column, or a database from before the column, reads
 * as no former names.
 */
function findStore(db, spec) {
  const { foldStoreName, matchStoreRef } = cliCore();
  const rows = db.prepare('SELECT * FROM doc_mount_points ORDER BY name COLLATE NOCASE').all();
  const needle = foldStoreName(String(spec == null ? '' : spec));
  if (needle) {
    const sameName = rows.filter((row) => foldStoreName(String(row.name || '')) === needle);
    if (sameName.length > 1) return { ambiguous: sameName };
  }
  const targets = rows.map((row) => ({
    id: row.id,
    name: String(row.name || ''),
    formerNames: parseFormerNames(row.formerNames),
    row,
  }));
  const match = matchStoreRef(spec, targets);
  return match ? { store: match.store.row, via: match.via } : null;
}

function parseFormerNames(value) {
  try {
    const names = JSON.parse(value || '[]');
    return Array.isArray(names) ? names.filter((name) => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

module.exports = {
  cliCore,
  findStore,
  isDockerContainer,
  resolveDataDirAndPassphrase,
  serverStartTarget,
  printDefaultInstanceHint,
  promptPassphrase,
  loadDbKey,
  pinDbKey,
  openEncryptedDb,
  openMainDb,
  openLlmLogsDb,
  openMountIndexDb,
  openReadContext,
  tryOpen,
  closeQuietly,
  decodeText,
  decodeCompressedTextInRows,
  UUID_RE,
  ambiguous,
  resolveCharacter,
  resolveCharactersByAlias,
  readVaultAliases,
  readVaultProperties,
  foldName,
  matchByName,
  resolveChat,
  resolveProject,
};
