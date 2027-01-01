'use strict';

/**
 * The one door for a write the CLI makes to an instance's database files
 * itself. (Most writes are not made here: the running server is asked for
 * them, through lib/cli/server-client.js.)
 *
 * `withWriteSession` claims the instance lock, then asks whether this CLI may
 * write to the instance at all, and only then hands out a writable connection.
 * In that order, a newer server cannot start between the question and the
 * write. However the work ends, its connections are closed and the lock is
 * released after them.
 *
 * The version rule is the server's (`lib/startup/version-guard.ts`): a
 * Quilltap older than the newest one that has opened the instance leaves it
 * alone, because it does not know what the newer one changed. There is no flag
 * to override it; the way through is the CLI of that version.
 *
 * `acquireWriteLock` and a writable open appear nowhere else
 * (`__tests__/cli-chokepoints.test.js`).
 */

const fs = require('fs');
const path = require('path');
const { cliCore, openMainDb, openLlmLogsDb, openMountIndexDb, closeQuietly } = require('./db-helpers');
const { acquireWriteLock, releaseWriteLock } = require('./lock-helpers');
const { CliError, toCliError } = require('./cli/errors');

/** The databases, by the server's names for them. */
const DATABASES = {
  main: { file: 'quilltap.db', open: openMainDb },
  'llm-logs': { file: 'quilltap-llm-logs.db', open: openLlmLogsDb },
  'mount-index': { file: 'quilltap-mount-index.db', open: openMountIndexDb },
};

/** Whether a read failed only because a process that was killed left the file to be rolled back. */
function needsRecovery(err) {
  const code = err && err.cause && err.cause.code;
  return code === 'SQLITE_READONLY_ROLLBACK' || code === 'SQLITE_READONLY_RECOVERY';
}

/**
 * The newest Quilltap that has opened the instance, or null when it records
 * none or has no main database. A main database that cannot be read throws:
 * nobody can say then that the write is safe.
 *
 * Read-only, so that a refusal leaves the files as they were. After a crash a
 * read-only connection cannot roll back what was left half-written; a writable
 * one does it on opening, which is safe under the lock this is called with.
 */
function instanceVersion({ dataDir, pepper }) {
  if (!fs.existsSync(path.join(dataDir, DATABASES.main.file))) return null;
  let db;
  try {
    try {
      db = openMainDb(dataDir, pepper, { readonly: true });
    } catch (err) {
      if (!needsRecovery(err)) throw err;
      db = openMainDb(dataDir, pepper, { readonly: false });
    }
    return cliCore().readHighestAppVersion(db);
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError('DB_OPEN_FAILED', `Cannot read which Quilltap last opened this instance: ${err.message}`);
  } finally {
    closeQuietly(db);
  }
}

/** Refuse (VERSION_TOO_OLD, exit 7) when a newer Quilltap than this CLI has opened the instance. */
function requireVersion(target) {
  const stored = instanceVersion(target);
  const mine = require('./cli/help').version();
  if (!cliCore().isOlderThanInstance(mine, stored)) return;
  throw new CliError(
    'VERSION_TOO_OLD',
    `This instance has been opened by Quilltap ${stored}, and this command is version ${mine}. ` +
      'An older version does not write to it. Nothing was changed.',
    {
      hint:
        `Run the same command with that version: "npx quilltap@${stored}" in place of "quilltap".` +
        (stored.includes('-') ? ' A development version may not be on npm; then use the command in its own checkout.' : ''),
      details: { cliVersion: mine, instanceVersion: stored },
    },
  );
}

/** Run `work` with the instance lock held. A refusal is LOCKED (exit 5); a lock that cannot be read, ERROR. */
async function underLock(dataDir, work) {
  try {
    acquireWriteLock(dataDir);
  } catch (err) {
    throw toCliError(err);
  }
  try {
    return await work();
  } finally {
    releaseWriteLock(dataDir);
  }
}

/**
 * Run `work({ openForWrite })` with the right to write to an instance's
 * databases.
 *
 * `target` is the instance's `{ dataDir, pepper }`. The key is loaded before
 * the lock is claimed, because loading it may ask for a passphrase.
 *
 * `purpose` is 'change', or 'copy' for a backup: that changes nothing, and an
 * older CLI must still be able to make one, so the version is not asked.
 *
 * `openForWrite(which, { mustExist = true })` opens 'main', 'llm-logs' or
 * 'mount-index'. A file that is not there is NOT_FOUND, or null with
 * `mustExist: false`.
 */
async function withWriteSession(target, { purpose }, work) {
  if (purpose !== 'change' && purpose !== 'copy') throw new Error(`Unknown purpose of a write session: ${purpose}`);
  const { dataDir, pepper } = target;
  return underLock(dataDir, async () => {
    if (purpose === 'change') requireVersion({ dataDir, pepper });
    const opened = [];
    const openForWrite = (which, { mustExist = true } = {}) => {
      const database = DATABASES[which];
      if (!database) throw new Error(`Unknown database '${which}' (expected one of: ${Object.keys(DATABASES).join(', ')})`);
      if (!mustExist && !fs.existsSync(path.join(dataDir, database.file))) return null;
      const db = database.open(dataDir, pepper, { readonly: false });
      opened.push(db);
      return db;
    };
    try {
      return await work({ openForWrite });
    } finally {
      opened.forEach(closeQuietly);
    }
  });
}

/**
 * Run `work` with the instance lock held and the version not asked. For
 * `instances restore-key` alone: it runs when no key opens the databases, so
 * it cannot read the version, and it writes the key file and no database.
 */
function withInstanceLockOnly(dataDir, work) {
  return underLock(dataDir, work);
}

module.exports = { withWriteSession, withInstanceLockOnly };
