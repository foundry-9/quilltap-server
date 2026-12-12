'use strict';

/**
 * `quilltap instances restore-key` — rebuild a lost `.dbkey`, or re-wrap an
 * existing one under a different passphrase, from the pepper itself.
 *
 * The pepper IS the database key; the `.dbkey` file is only a wrapper around
 * it. So an operator who kept the pepper printed at first-run setup (or who
 * runs with `ENCRYPTION_MASTER_PEPPER` in the environment) can always rebuild
 * the wrapper — including under a new passphrase, when the old one is gone.
 * The server can already do this for the *lost-file* half through
 * `/api/v1/system/unlock?action=store`, but only while it is running and only
 * from the env var; a forgotten passphrase leaves it stuck in locked mode with
 * no way in. This is the offline twin, and it also covers the re-wrap.
 *
 * The load-bearing safety property: a `.dbkey` holding the WRONG pepper is
 * worse than no `.dbkey` at all — the server unwraps it, hands SQLCipher a key
 * that decrypts nothing, and reports what looks like a corrupt database (or,
 * with the env var also set, exits fatally on the hash mismatch). So the
 * candidate pepper is proved against the encrypted databases on disk BEFORE
 * anything is written, and that proof cannot be waived while an encrypted
 * database exists to check.
 */

const fs = require('fs');
const path = require('path');

const {
  INTERNAL_PASSPHRASE,
  getDbKeyPath,
  hashPepper,
  readDbKeyFile,
  tryDecryptDbKey,
  encryptDbKey,
  preserveExtraFields,
  writeDbKeyFile,
  putBackDbKeyFile,
  writeDbKeyBackup,
} = require('./dbkey');
const { promptPassphrase, openEncryptedDb, resolveDataDirAndPassphrase } = require('./db-helpers');
const { acquireWriteLock, releaseWriteLock } = require('./lock-helpers');
const { expandPath, setInstancePassphrase, readInstances } = require('./instances');
const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');

/** Mirror of lib/startup/db-encryption-state.ts. */
const SQLITE_MAGIC = 'SQLite format 3\0';

/** The three databases the one pepper opens, main first — it is the authority. */
const DATABASES = [
  { filename: 'quilltap.db', label: 'main database' },
  { filename: 'quilltap-llm-logs.db', label: 'LLM logs database' },
  { filename: 'quilltap-mount-index.db', label: 'mount index database' },
];

/**
 * 'encrypted' | 'plaintext' | 'absent' — by file header, exactly as the server
 * decides whether a database still needs converting.
 */
function databaseState(dbPath) {
  if (!fs.existsSync(dbPath)) return 'absent';
  const fd = fs.openSync(dbPath, 'r');
  try {
    const header = Buffer.alloc(16);
    // Read into the Buffer itself — `new Uint8Array(buf)` would COPY it and
    // the read would land in the copy, leaving `header` all zeroes (which
    // reads as "encrypted" for every file on disk).
    const read = fs.readSync(fd, header, 0, 16, 0);
    if (read < 16) return 'plaintext';
    return header.toString('utf8') === SQLITE_MAGIC ? 'plaintext' : 'encrypted';
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Prove the candidate pepper against every encrypted database in `dataDir`.
 *
 * Returns `{ proved, results }` — `proved` is true only when at least one
 * encrypted database opened AND none that was encrypted failed. Opening is
 * read-only and reads the schema page, which is what actually exercises the
 * key.
 */
function provePepper(dataDir, pepper) {
  const results = [];
  for (const { filename, label } of DATABASES) {
    const dbPath = path.join(dataDir, filename);
    const state = databaseState(dbPath);
    if (state !== 'encrypted') {
      results.push({ label, filename, state, ok: null });
      continue;
    }
    let db;
    try {
      db = openEncryptedDb(dbPath, pepper, { readonly: true, friendlyName: label });
      db.prepare('SELECT count(*) AS n FROM sqlite_master').get();
      results.push({ label, filename, state, ok: true });
    } catch (err) {
      results.push({ label, filename, state, ok: false, error: err.message });
    } finally {
      if (db) {
        try { db.close(); } catch { /* best effort */ }
      }
    }
  }
  const checked = results.filter((r) => r.ok !== null);
  const proved = checked.length > 0 && checked.every((r) => r.ok === true);
  return { proved, results };
}

/**
 * Back an existing key file up beside itself, byte for byte, returning the
 * backup path. Written through the key file's safe write (exactly 0600,
 * flushed, renamed into place), so a copy cut short leaves no partial backup.
 */
function backupDbKey(dataDir) {
  const dbkeyPath = getDbKeyPath(dataDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${dbkeyPath}.bak-${stamp}`;
  writeDbKeyBackup(dataDir, backupPath);
  return backupPath;
}

/**
 * Resolve the target data directory from either a registered instance name or
 * an explicit instance root, returning the registry name when there is one so
 * a stored passphrase can be kept honest afterwards. Goes through the CLI's
 * one resolver with `fallbacks: 'explicit-only'`: a key file is rebuilt only
 * for an instance named on the line, never for QUILLTAP_DATA_DIR, the
 * registered default or the platform default. The command passes the
 * dispatcher's resolver (`ctx.instance`) as `resolve`.
 */
function resolveTarget(name, dataDirFlag, resolve = resolveDataDirAndPassphrase) {
  if (name && dataDirFlag) {
    throw new CliUsageError('FLAG_CONFLICT', 'Specify either an instance name or --data-dir, not both.');
  }
  let resolved;
  try {
    resolved = resolve({ instance: name, dataDir: dataDirFlag, fallbacks: 'explicit-only' });
  } catch (err) {
    // The resolver's "no target" (InstanceRootError 'no-target'; the CLI's
    // door turns it into MISSING_ARGUMENT) gets restore-key's own usage line.
    if (err && (err.code === 'no-target' || err.code === 'MISSING_ARGUMENT')) {
      throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap instances restore-key <name> | --data-dir <instance-root>');
    }
    throw err;
  }
  if (resolved.source === 'instance-flag') {
    return { dataDir: resolved.dataDir, instanceName: resolved.instanceName, root: resolved.root };
  }
  // Accept either the instance root or the data directory itself.
  const root = path.basename(resolved.root) === 'data' ? path.dirname(resolved.root) : resolved.root;
  const dataDir = path.join(root, 'data');
  const registry = readInstances();
  const match = Object.entries(registry.instances || {}).find(
    ([, entry]) => expandPath(entry.path) === root,
  );
  return { dataDir, instanceName: match ? match[0] : null, root };
}

/**
 * Rebuild `<dataDir>/quilltap.dbkey` from the pepper.
 *
 * @param {object} opts
 * @param {string} opts.name            Registered instance name (optional)
 * @param {string} opts.dataDir         Instance root or data dir (optional)
 * @param {string} opts.passphrase      Passphrase for the new file (non-interactive)
 * @param {boolean} opts.noPassphrase   Write with no user passphrase, don't prompt
 * @param {boolean} opts.write          --write (-y, --yes): apply without the "Apply?"
 *                                      question; the new passphrase comes from
 *                                      --passphrase-file or --no-passphrase, or is asked
 *                                      for on a terminal (INPUT_REQUIRED elsewhere)
 * @param {object} opts.guard           The dispatcher's context: `confirmWrite`,
 *                                      `dryRun` (spec §5.5)
 * @param {Function} [opts.resolve]    The instance resolver (the dispatcher's ctx.instance)
 * @returns {Promise<object>} what was done (the command's `data`): `{ instance,
 *   dataDir, dbkeyPath, pepperSource, databases, proved, existing,
 *   backupPath, passphrase, registryPassphrase, archivesNeedOldPassphrase }`
 *
 * Rewriting the key file is destructive (spec §5.5). Everything up to the
 * write — the lock, the pepper, the proof, what is on disk — is the preview;
 * the guard (`opts.guard.confirmWrite`) then decides, which replaces the
 * confirmation questions of 4.16. Text goes through the output sink; the
 * different-pepper warning always reaches stderr, so a person asked "Apply?"
 * has seen it.
 */
/** What to pass so a run that writes the key file needs no passphrase question. */
const PASSPHRASE_CHOICE_HINT = 'Pass --passphrase-file <path> for the new key file, or --no-passphrase for none.';

/** Whether the new key file's passphrase was given on the command line. */
function passphraseGiven(opts) {
  return Boolean(opts.noPassphrase) || (opts.passphrase !== undefined && opts.passphrase !== '');
}

async function restoreKey(opts) {
  const o = out();
  const guard = opts.guard;

  // A run that will write without a terminal must say what the new key file's
  // passphrase is; it never defaults to none (§5.5). Refused before the lock.
  if (opts.write && !passphraseGiven(opts) && o.noInput) {
    throw new CliError(
      'INPUT_REQUIRED',
      'The passphrase for the rebuilt key file needs an answer, and this run asks no questions (--no-input, or stdin is not a terminal).',
      { hint: PASSPHRASE_CHOICE_HINT },
    );
  }
  const target = resolveTarget(opts.name, opts.dataDir, opts.resolve);
  const { dataDir } = target;

  if (!fs.existsSync(dataDir)) {
    throw new CliError('NOT_FOUND', `Data directory does not exist: ${dataDir}`);
  }

  o.line(`Instance:    ${target.instanceName || '(unregistered)'}`);
  o.line(`Data dir:    ${dataDir}`);

  // The server keeps the pepper and the effective passphrase in memory; a file
  // rewritten underneath it would leave both stale (archive encryption reads
  // the cached passphrase). Recovery happens with the instance down.
  try {
    acquireWriteLock(dataDir);
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(err && err.locked ? 'LOCKED' : 'ERROR', err && err.message ? err.message : String(err));
  }

  const record = {
    instance: target.instanceName || null,
    dataDir,
    dbkeyPath: getDbKeyPath(dataDir),
    pepperSource: null,
    databases: [],
    proved: false,
    existing: 'none',
    backupPath: null,
    passphrase: null,
    registryPassphrase: null,
    archivesNeedOldPassphrase: false,
  };

  try {
    // ---- 1. The pepper. Never a flag: a command line lands in shell history
    // and in `ps`. Environment or hidden prompt only.
    let pepper = (process.env.ENCRYPTION_MASTER_PEPPER || '').trim();
    if (pepper) {
      record.pepperSource = 'environment';
      o.line('Pepper:      from ENCRYPTION_MASTER_PEPPER');
    } else {
      pepper = (await promptPassphrase('Encryption master pepper (hidden): ')).trim();
      if (!pepper) {
        throw new CliError('INPUT_REQUIRED', 'No pepper provided. Set ENCRYPTION_MASTER_PEPPER or paste it at the prompt.');
      }
      record.pepperSource = 'prompt';
    }
    if (Buffer.from(pepper, 'base64').length !== 32) {
      o.warn('PEPPER_SHAPE', 'that does not look like a Quilltap pepper (44-char base64 of 32 bytes).', {
        text: 'Warning:     that does not look like a Quilltap pepper (44-char base64 of 32 bytes).',
      });
    }

    // ---- 2. Prove it against the databases before writing anything.
    const { proved, results } = provePepper(dataDir, pepper);
    record.databases = results;
    record.proved = proved;
    o.line('');
    for (const r of results) {
      if (r.state === 'absent') {
        o.line(`  ${r.filename.padEnd(28)} absent`);
      } else if (r.state === 'plaintext') {
        o.line(`  ${r.filename.padEnd(28)} unencrypted (nothing to check against)`);
      } else if (r.ok) {
        o.line(`  ${r.filename.padEnd(28)} opens with this pepper ✓`);
      } else {
        o.line(`  ${r.filename.padEnd(28)} DOES NOT OPEN — ${r.error.split('\n')[0]}`);
      }
    }
    o.line('');

    const failures = results.filter((r) => r.ok === false);
    if (failures.length > 0) {
      throw new CliError(
        'ERROR',
        'This pepper does not open the databases on disk. Refusing to write a .dbkey that\n' +
        'would make an intact instance look corrupt. If the files are cloud-evicted rather\n' +
        'than wrongly keyed, run `quilltap file-verify` first and try again.',
        { details: { databases: results } },
      );
    }
    if (!proved) {
      o.line('No encrypted database exists here, so the pepper cannot be proved.');
      if (results.some((r) => r.state === 'plaintext')) {
        o.line('The databases are still unencrypted — the server will encrypt them with');
        o.line('this pepper on its next start, whether or not it is the original one.');
      }
    }

    // ---- 3. What is already on disk. A key file that is there but cannot be
    // parsed (a write cut short, a damaged disk) is what this command exists
    // for: it is kept as a backup, byte for byte, and replaced (#563). One
    // that cannot be read at all (an fs error: permissions, an I/O error) is
    // not damaged: stop, naming the path and the system error, and change
    // nothing. A parse error's message quotes the file's text, so it is
    // never repeated; an fs error's names only the call and the path.
    let existing = null;
    let existingDamaged = false;
    try {
      existing = readDbKeyFile(dataDir);
    } catch (err) {
      if (err && err.code) {
        throw new CliError('ERROR', `Could not read the existing .dbkey at ${record.dbkeyPath}: ${err.message}`);
      }
      existingDamaged = true;
      record.existing = 'damaged';
      o.line('The existing .dbkey cannot be parsed; it will be kept as a backup and replaced.');
    }
    let replacingDifferentPepper = false;
    if (existing) {
      if (existing.pepperHash === hashPepper(pepper)) {
        record.existing = 'same-pepper';
        o.line('An existing .dbkey already holds this pepper — rewrapping it.');
      } else {
        replacingDifferentPepper = true;
        record.existing = 'different-pepper';
        // A risk the person is about to take: on stderr even under --json
        // and --quiet.
        o.warn(
          'DIFFERENT_PEPPER',
          'the existing .dbkey holds a DIFFERENT pepper than the one given.',
          { text: 'WARNING: the existing .dbkey holds a DIFFERENT pepper than the one given.', always: true },
        );
        if (proved) {
          o.line('The databases opened with the new one, so the file on disk is the stale part.');
        }
      }
    }

    // ---- 4. The guard: the preview above, then --write, the terminal's
    // "Apply?", --dry-run, or WRITE_REQUIRED.
    if (!opts.write) {
      o.line(`Would write ${record.dbkeyPath}${existing || existingDamaged ? ' (the current file is kept as a timestamped backup)' : ''}.`);
    }
    if (!(await guard.confirmWrite(record, { writeHint: passphraseGiven(opts) ? null : PASSPHRASE_CHOICE_HINT }))) {
      return guard.dryRun(record);
    }

    // ---- 5. The passphrase for the rebuilt file: --no-passphrase, the
    // global --passphrase-file (or --passphrase), else asked (on a terminal;
    // checked above otherwise).
    let newPassphrase;
    if (opts.noPassphrase) {
      newPassphrase = '';
    } else if (opts.passphrase !== undefined && opts.passphrase !== '') {
      newPassphrase = opts.passphrase;
    } else {
      newPassphrase = await promptPassphrase('Passphrase for the rebuilt .dbkey (blank for none): ');
      if (newPassphrase) {
        const again = await promptPassphrase('Confirm passphrase: ');
        if (again !== newPassphrase) {
          throw new CliError('BAD_VALUE', 'Passphrases did not match.');
        }
      }
    }

    const hadUserPassphrase = existing
      ? tryDecryptDbKey(existing, INTERNAL_PASSPHRASE) === null
      : false;
    const effective = newPassphrase.length > 0 ? newPassphrase : INTERNAL_PASSPHRASE;

    // ---- 6. Write, then read back and prove the round trip.
    // The backup is taken before the write; if it cannot be taken, nothing is
    // written, so the only copy of the old file stays where it is.
    let backupPath = null;
    if (existing || existingDamaged) {
      try {
        backupPath = backupDbKey(dataDir);
      } catch (err) {
        throw new CliError('ERROR', `Could not keep the existing .dbkey as a backup (${err && err.message ? err.message : String(err)}); nothing was written.`);
      }
    }

    // `minServerVersion` (the Electron shell's version floor) rides along in
    // the same file without belonging to the wrapping — carry it, and anything
    // like it, across the rebuild.
    const rebuilt = preserveExtraFields(existing, encryptDbKey(pepper, effective));
    try {
      writeDbKeyFile(dataDir, rebuilt);
    } catch (err) {
      // A refused write (a key file this process may not write, a full disk)
      // is reported with the path and the system error, which names the call
      // and the path only. The backup taken above stays where it is, so the
      // message names it.
      throw new CliError(
        'ERROR',
        `Could not write the .dbkey at ${getDbKeyPath(dataDir)} (${err && err.message ? err.message : String(err)}).` +
        (backupPath ? ` The previous key file is kept at ${backupPath}.` : ''),
      );
    }

    // The read-back is strict: a file that cannot be read back, or does not
    // unwrap to this pepper, is a failed round trip. A read that throws is
    // one too; its message is never printed (a parse error quotes the
    // file's text, and the new file holds a wrapping).
    let written = null;
    try {
      written = readDbKeyFile(dataDir);
    } catch {
      written = null;
    }
    record.backupPath = backupPath;
    record.passphrase = newPassphrase ? 'set' : 'none';
    const roundTrip = written && tryDecryptDbKey(written, effective);
    if (roundTrip !== pepper) {
      if (!backupPath) {
        // No previous file: nothing to put back. Say so, and leave the
        // unverified file where it is for the operator to inspect.
        throw new CliError(
          'ERROR',
          'Wrote the .dbkey but could not read the pepper back. There was no previous key file to put back; ' +
          `the unverified file is left at ${getDbKeyPath(dataDir)}.`,
        );
      }
      // Put the previous file back through the same safe write as the
      // rebuild, never a copy over the key file in place. The backup is left
      // where it is either way; if the put-back fails, it is the one copy of
      // the old key, so the error names it.
      try {
        putBackDbKeyFile(dataDir, backupPath);
      } catch (err) {
        throw new CliError(
          'ERROR',
          'Wrote the .dbkey but could not read the pepper back, and could not put the previous file back ' +
          `(${err && err.message ? err.message : String(err)}). The previous key file is kept at ${backupPath}.`,
        );
      }
      throw new CliError('ERROR', 'Wrote the .dbkey but could not read the pepper back — restored the previous file.');
    }

    o.line('');
    // 0600 after the safe write; a key file written in place (where its place
    // allows no rename) keeps the mode it had, so the line reads it back.
    const writtenMode = (fs.statSync(getDbKeyPath(dataDir)).mode & 0o777).toString(8).padStart(4, '0');
    o.line(`Wrote ${getDbKeyPath(dataDir)} (mode ${writtenMode}).`);
    if (backupPath) {
      o.line(existingDamaged
        ? `The existing .dbkey could not be parsed and has been kept as ${backupPath}.`
        : `Previous file kept at ${path.basename(backupPath)}.`);
    }
    o.line(
      newPassphrase
        ? 'The instance now unlocks with the passphrase you just set.'
        : 'The instance now opens with no passphrase.',
    );

    // ---- 7. Keep the registry's stored passphrase honest.
    if (target.instanceName) {
      setInstancePassphrase(target.instanceName, newPassphrase);
      record.registryPassphrase = newPassphrase ? 'updated' : 'cleared';
      o.line(
        newPassphrase
          ? `Updated the stored passphrase for "${target.instanceName}".`
          : `Cleared the stored passphrase for "${target.instanceName}".`,
      );
    }

    // ---- 8. The one thing a re-wrap does NOT carry with it.
    const passphraseChanged =
      replacingDifferentPepper ||
      hadUserPassphrase !== (newPassphrase.length > 0) ||
      (hadUserPassphrase && newPassphrase.length > 0);
    if (existing && passphraseChanged) {
      record.archivesNeedOldPassphrase = true;
      o.line('');
      o.line('Note: character ARCHIVE bundles in files/ are encrypted with the passphrase,');
      o.line('not the pepper. This command does not rewrite them — bundles made under the');
      o.line('old passphrase still want the old one. The server\'s Change Passphrase card');
      o.line('re-encrypts them; this offline path cannot.');
    }
    return record;
  } finally {
    releaseWriteLock(dataDir);
  }
}

module.exports = { restoreKey, provePepper, databaseState, resolveTarget };
