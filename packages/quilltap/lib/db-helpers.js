'use strict';

const path = require('path');
const fs = require('fs');

// The server's own modules for what the CLI shares with it (`lib/cli-core/`,
// bundled into cli-core.generated.js by scripts/build-cli-core.mjs). Required
// on first use, so a command that opens no database loads none of it.
function cliCore() {
  return require('./cli-core.generated');
}

const CTRL_C = String.fromCharCode(3);
const CTRL_D = String.fromCharCode(4);
const DEL = String.fromCharCode(0x7F);

function resolveDataDir(overrideDir) {
  if (overrideDir) {
    const resolved = overrideDir.startsWith('~')
      ? path.join(require('os').homedir(), overrideDir.slice(1))
      : overrideDir;
    return path.join(resolved, 'data');
  }
  if (process.env.QUILLTAP_DATA_DIR) {
    return path.join(process.env.QUILLTAP_DATA_DIR, 'data');
  }
  const { getDefaultBaseDir } = require('./platform-paths');
  return path.join(getDefaultBaseDir(), 'data');
}

// Resolve the data dir + database passphrase a subcommand should use, given
// the raw flag values it parsed. `--instance Foo` looks up the registry; an
// explicit `--data-dir` or `--passphrase` still wins so callers can override.
// Errors out if both `--instance` and `--data-dir` were supplied — these
// configure the same thing two different ways and must not silently disagree.
//
// Precedence order (highest to lowest):
//   1. --data-dir (explicit override)
//   2. --instance (explicit instance)
//   3. QUILLTAP_DATA_DIR env var (an Ariel terminal sets it, so a bare
//      `quilltap` there addresses the instance the terminal belongs to)
//   4. registered default instance
//   5. OS platform default
//
// Returns `usedPlatformDefault: true` only when falling back to the true
// platform default (no flags, no env var, no registered default).
// Callers can use this to decide whether to prompt the user with a
// "did you forget --instance?" hint.
function resolveDataDirAndPassphrase({ dataDir, instance, passphrase }) {
  if (dataDir && instance) {
    throw new Error('Specify either --instance or --data-dir, not both.');
  }
  if (instance) {
    const { resolveInstance } = require('./instances');
    const inst = resolveInstance(instance);
    return {
      dataDir: path.join(inst.path, 'data'),
      passphrase: passphrase || inst.passphrase || '',
      instanceName: inst.name,
      usedPlatformDefault: false,
    };
  }
  if (!dataDir && !process.env.QUILLTAP_DATA_DIR) {
    const { getDefaultInstance, resolveInstance } = require('./instances');
    const defaultName = getDefaultInstance();
    if (defaultName) {
      try {
        const inst = resolveInstance(defaultName);
        return {
          dataDir: path.join(inst.path, 'data'),
          passphrase: passphrase || inst.passphrase || '',
          instanceName: inst.name,
          usedPlatformDefault: false,
        };
      } catch {
        // Fall through to env var / platform default if default resolution fails
      }
    }
  }
  const usedPlatformDefault = !dataDir && !process.env.QUILLTAP_DATA_DIR;
  return {
    dataDir: resolveDataDir(dataDir),
    passphrase: passphrase || '',
    instanceName: null,
    usedPlatformDefault,
  };
}

// Print a one-line stderr hint when the CLI silently fell back to the platform
// default instance but the user has registered alternatives — Friday, Ignite,
// etc. The hint fires at most once per process so repeated openDb() calls
// inside a single subcommand stay quiet.
let _instanceHintPrinted = false;
function printDefaultInstanceHint(resolved) {
  if (_instanceHintPrinted) return;
  if (!resolved || !resolved.usedPlatformDefault) return;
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
  process.stderr.write(
    `Hint: using the default instance (${resolved.dataDir}). ` +
    `Registered: ${names}. Pass --instance <name> to target one. ` +
    `(set QUILLTAP_QUIET_HINTS=1 to silence)\n`
  );
}

function promptPassphrase(prompt) {
  return new Promise((resolve, reject) => {
    const readline = require('readline');
    if (!process.stdin.isTTY) {
      reject(new Error('This database requires a passphrase. Use --passphrase <pass> or set QUILLTAP_DB_PASSPHRASE'));
      return;
    }
    process.stdout.write(prompt || 'Passphrase: ');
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
        process.stdout.write('\n');
        resolve(passphrase);
      } else if (c === CTRL_C) {
        process.stdin.setRawMode(false);
        process.stdin.removeListener('data', onData);
        process.stdin.pause();
        rl.close();
        process.stdout.write('\n');
        process.exit(130);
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

async function loadDbKey(dataDir, passphrase) {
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
      throw new Error('No passphrase provided');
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
    throw new Error(`${friendlyName} not found: ${dbPath}`);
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
  const db = new Database(dbPath, { readonly });

  try {
    core.prepareConnection(db, spec, pepper || null);
  } catch (err) {
    db.close();
    throw new Error(`Cannot open ${friendlyName}: ${err.message}\n` +
      'The database may be encrypted with a different key, or the .dbkey file may be missing.');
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
 * printing. Raw SQL (`quilltap db "SELECT content …"`, `--repl`) hands BLOBs to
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
// Throws an `ambiguous` error (with `.ambiguous = true`) when multiple rows
// match so callers can surface a clean list instead of a stack trace.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ambiguous(kind, rows) {
  const list = rows.slice(0, 10).map(r => `  ${r.id}  ${r.name || r.title || ''}`).join('\n');
  const more = rows.length > 10 ? `\n  … and ${rows.length - 10} more` : '';
  const err = new Error(`Multiple ${kind}s match. Use a UUID or a more specific name:\n${list}${more}`);
  err.ambiguous = true;
  return err;
}

// Read the `aliases` array out of a character vault's `properties.json`.
// The 4.6 vault cutover dropped the `aliases` (and `pronouns`) columns from
// the `characters` table — they now live only in the per-character vault — so
// any alias lookup has to go through the mount-index DB. `mounts` is that
// handle; `mountPointId` is `characters.characterDocumentMountPointId`.
// Returns [] for a missing/empty/unparseable vault so callers can treat the
// absence of aliases as "no match" rather than an error.
function readVaultAliases(mounts, mountPointId) {
  if (!mounts || !mountPointId) return [];
  const rec = mounts.prepare(
    `SELECT d.content AS content
       FROM doc_mount_file_links l
       JOIN doc_mount_documents d ON d.fileId = l.fileId
      WHERE l.mountPointId = ? AND LOWER(l.relativePath) = 'properties.json'
      LIMIT 1`
  ).get(mountPointId);
  if (!rec || !rec.content) return [];
  try {
    const props = JSON.parse(rec.content);
    return Array.isArray(props.aliases)
      ? props.aliases.filter((a) => typeof a === 'string')
      : [];
  } catch {
    return [];
  }
}

// Find characters whose vault aliases contain `query` (case-insensitive
// substring). Requires a mount-index DB handle; returns [{ id, name }].
// Scans every vaulted character's `properties.json` — fine for a CLI, and only
// reached on the fuzzy-resolution fallback (a clean name match returns first).
function resolveCharactersByAlias(db, mounts, query) {
  if (!mounts) return [];
  const needle = query.toLowerCase();
  const chars = db.prepare(
    'SELECT id, name, characterDocumentMountPointId AS mp FROM characters WHERE characterDocumentMountPointId IS NOT NULL'
  ).all();
  const matches = [];
  for (const c of chars) {
    const aliases = readVaultAliases(mounts, c.mp);
    if (aliases.some((a) => a.toLowerCase().includes(needle))) {
      matches.push({ id: c.id, name: c.name });
    }
  }
  return matches;
}

// Resolve a UUID / name / alias to a single { id, name } row.
//
// `openMounts` (optional) is a zero-arg function that returns a mount-index DB
// handle (e.g. `ctx.openMounts`). When supplied, the fuzzy fallback also
// matches against vault-stored aliases; when omitted (or if the mount-index DB
// can't be opened), resolution degrades gracefully to UUID + name only.
function resolveCharacter(db, query, openMounts = null) {
  if (UUID_RE.test(query)) {
    const row = db.prepare('SELECT id, name FROM characters WHERE id = ?').get(query);
    if (!row) throw new Error(`No character with id ${query}`);
    return row;
  }
  const exact = db.prepare(
    'SELECT id, name FROM characters WHERE LOWER(name) = LOWER(?)'
  ).all(query);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw ambiguous('character', exact);
  }

  const candidates = db.prepare(
    'SELECT id, name FROM characters WHERE LOWER(name) LIKE LOWER(?) ORDER BY name'
  ).all(`%${query}%`);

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

  if (candidates.length === 0) throw new Error(`No character matching '${query}'`);
  if (candidates.length > 1) throw ambiguous('character', candidates);
  return candidates[0];
}

function resolveChat(db, query) {
  if (UUID_RE.test(query)) {
    const row = db.prepare('SELECT id, title, chatType, projectId FROM chats WHERE id = ?').get(query);
    if (!row) throw new Error(`No chat with id ${query}`);
    return row;
  }
  const fuzzy = db.prepare(
    "SELECT id, title, chatType, projectId, lastMessageAt FROM chats WHERE LOWER(title) LIKE LOWER(?) ORDER BY lastMessageAt DESC"
  ).all(`%${query}%`);
  if (fuzzy.length === 0) throw new Error(`No chat matching '${query}'`);
  if (fuzzy.length > 1) throw ambiguous('chat', fuzzy);
  return fuzzy[0];
}

function resolveProject(db, query) {
  if (UUID_RE.test(query)) {
    const row = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(query);
    if (!row) throw new Error(`No project with id ${query}`);
    return row;
  }
  const fuzzy = db.prepare(
    'SELECT id, name FROM projects WHERE LOWER(name) LIKE LOWER(?) ORDER BY name'
  ).all(`%${query}%`);
  if (fuzzy.length === 0) throw new Error(`No project matching '${query}'`);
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
  resolveDataDir,
  resolveDataDirAndPassphrase,
  printDefaultInstanceHint,
  promptPassphrase,
  loadDbKey,
  openEncryptedDb,
  openMainDb,
  openLlmLogsDb,
  openMountIndexDb,
  decodeText,
  decodeCompressedTextInRows,
  UUID_RE,
  ambiguous,
  resolveCharacter,
  resolveCharactersByAlias,
  readVaultAliases,
  resolveChat,
  resolveProject,
};
