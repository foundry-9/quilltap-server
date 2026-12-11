'use strict';

/**
 * `.dbkey` file primitives for the CLI.
 *
 * The instance's one and only `quilltap.dbkey` wraps the pepper — the actual
 * SQLCipher key for all three databases — in AES-256-GCM under a PBKDF2 key
 * derived from the operator's passphrase (or an internal sentinel when no
 * passphrase is set). The format, the wrap and the unwrap are the server's
 * own `lib/startup/dbkey-file.ts`, reached through the core bundle
 * (`cli-core.generated.js`); this file only keeps the CLI's `dataDir`-based
 * signatures, so `db-helpers.loadDbKey`, `instances.verifyPassphrase` and
 * `instances restore-key` call it as they always have.
 *
 * The bundle is required on first use, so a command that never touches the
 * key file loads none of it.
 */

const fs = require('fs');

function core() {
  return require('./cli-core.generated');
}

/**
 * What the key file's writes tell the person running the command. One thing
 * reaches them: a write that had to be made in place, because the key file
 * cannot be replaced by a rename where it is (a key file bind-mounted on its
 * own, a folder that cannot be written). The context carries the path and the
 * system error's code, never the content. It is a warning in the envelope
 * under `--json` and a line on stderr otherwise.
 */
const keyFileLog = {
  debug() {},
  info() {},
  error() {},
  warn(message, context) {
    const where = context && context.path
      ? ` (${context.path}${context.code ? `, ${context.code}` : ''})`
      : '';
    require('./cli/output').out().warn('KEY_FILE_WRITE', `${message}${where}`);
  },
};

/** What `decryptDbKey` throws when the passphrase or the file is wrong. */
const UNWRAP_FAILED_MESSAGE =
  "That passphrase does not open this instance's key file, or the key file is damaged.";

function getDbKeyPath(dataDir) {
  return core().dbKeyPathFor(dataDir);
}

/** SHA-256 of the plaintext pepper, hex — the file's `pepperHash` field. */
function hashPepper(pepper) {
  return core().hashPepper(pepper);
}

/**
 * Read and parse `<dataDir>/quilltap.dbkey`, returning null when absent and
 * throwing when it cannot be read or parsed. Drops the legacy
 * `hasPassphrase` flag from what it returns but never rewrites the file
 * (`readOnly`): a CLI read writes nothing, and `restore-key` backs the file
 * up byte for byte.
 */
function readDbKeyFile(dataDir) {
  return core().readDbKeyFile(getDbKeyPath(dataDir), undefined, { readOnly: true });
}

/**
 * Unwrap the pepper from parsed `.dbkey` contents, checking it against the
 * file's `pepperHash`. Throws one message on a wrong passphrase, a damaged
 * file or a hash that does not match.
 */
function decryptDbKey(data, passphrase) {
  const pepper = core().unwrapPepper(data, passphrase);
  if (pepper === null) {
    throw new Error(UNWRAP_FAILED_MESSAGE);
  }
  return pepper;
}

/** Unwrap, returning null instead of throwing. */
function tryDecryptDbKey(data, passphrase) {
  return core().unwrapPepper(data, passphrase);
}

/** Wrap a pepper for storage, generating a fresh salt and IV. */
function encryptDbKey(pepper, passphrase) {
  return core().wrapPepper(pepper, passphrase);
}

/**
 * Copy every field the wrapping does not own (the core's
 * `KEY_WRAPPER_FIELDS`) from an old key file onto a freshly wrapped one, so
 * rebuilding a `.dbkey` never quietly drops a field some other part of
 * Quilltap depends on — `minServerVersion`, for one.
 */
function preserveExtraFields(existing, fresh) {
  if (!existing) return fresh;
  const wrapperFields = core().KEY_WRAPPER_FIELDS;
  for (const [key, value] of Object.entries(existing)) {
    if (!wrapperFields.has(key)) {
      fresh[key] = value;
    }
  }
  return fresh;
}

/**
 * Write the key file at mode 0600, creating the data directory if needed.
 * Atomic: a write cut short leaves the old file whole. Where the file's
 * place allows no rename it is written in place, and the person is warned.
 */
function writeDbKeyFile(dataDir, data) {
  core().writeDbKeyFile(getDbKeyPath(dataDir), data, keyFileLog);
}

/**
 * Put a backup's bytes back as the key file, byte for byte, through the same
 * atomic write (mode 0600, folder flushed, a symlink written through). Throws
 * when the backup cannot be read or the write fails; the backup is never
 * touched.
 */
function putBackDbKeyFile(dataDir, backupPath) {
  core().writeDbKeyFileContent(getDbKeyPath(dataDir), fs.readFileSync(backupPath), keyFileLog);
}

/**
 * Copy the key file's bytes, byte for byte, to `backupPath` through the same
 * safe write (exactly 0600, flushed, renamed into place), so a copy cut short
 * leaves no partial backup behind. Throws on a failure.
 */
function writeDbKeyBackup(dataDir, backupPath) {
  core().writeDbKeyFileContent(backupPath, fs.readFileSync(getDbKeyPath(dataDir)), keyFileLog);
}

module.exports = {
  /** The instance's single key file. One pepper per instance. */
  get DBKEY_FILENAME() { return core().DBKEY_FILENAME; },
  /** Sentinel used to wrap the pepper when the operator sets no passphrase. */
  get INTERNAL_PASSPHRASE() { return core().INTERNAL_PASSPHRASE; },
  get KEY_WRAPPER_FIELDS() { return core().KEY_WRAPPER_FIELDS; },
  get PBKDF2_ITERATIONS() { return core().PBKDF2_ITERATIONS; },
  preserveExtraFields,
  getDbKeyPath,
  hashPepper,
  readDbKeyFile,
  decryptDbKey,
  tryDecryptDbKey,
  encryptDbKey,
  writeDbKeyFile,
  putBackDbKeyFile,
  writeDbKeyBackup,
};
