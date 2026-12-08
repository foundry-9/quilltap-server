/**
 * The `.dbkey` file core: the format, the wrap and the unwrap, for the server
 * and the CLI alike.
 *
 * The instance's one `quilltap.dbkey` wraps the pepper — the key for all
 * three databases — in AES-256-GCM under a PBKDF2 key derived from the
 * operator's passphrase, or from `INTERNAL_PASSPHRASE` when none is set. This
 * module is pure (Node built-ins and `./pepper-crypto` only), so the CLI runs
 * it from its core bundle (`lib/cli-core/`) and keeps no copy of its own.
 *
 * The state machine, `process.env`, the passphrase cache and where the data
 * directory is stay in `dbkey.ts`; the CLI's `packages/quilltap/lib/dbkey.js`
 * wraps this module with its `dataDir`-based signatures.
 *
 * Reading the parameters off the file rather than the constants is
 * deliberate: it keeps older files decrypting after a parameter upgrade. The
 * constants are used only when writing a fresh wrapping.
 *
 * Functions that log take an optional `log`; left out, nothing is logged.
 */

import fs from 'fs';
import path from 'path';
import {
  type PepperCryptoParams,
  decryptPepperWithParams,
  encryptPepperWithParams,
  hashPepper,
} from './pepper-crypto';

// ============================================================================
// Types
// ============================================================================

/**
 * The JSON structure of the `quilltap.dbkey` file on disk.
 *
 * Contains all cryptographic parameters needed to decrypt the pepper,
 * plus a hash for verification. The file is intentionally opaque — it does
 * not reveal whether a user passphrase was used.
 */
export interface DbKeyFileData {
  /** Schema version for forward compatibility */
  version: number;
  /** Encryption algorithm used (always 'aes-256-gcm') */
  algorithm: string;
  /** Key derivation function (always 'pbkdf2') */
  kdf: string;
  /** Number of PBKDF2 iterations */
  kdfIterations: number;
  /** PBKDF2 digest algorithm */
  kdfDigest: string;
  /** Random salt for PBKDF2 key derivation (hex-encoded) */
  salt: string;
  /** Initialization vector for AES-GCM (hex-encoded) */
  iv: string;
  /** Encrypted pepper data (hex-encoded) */
  ciphertext: string;
  /** GCM authentication tag for tamper detection (hex-encoded) */
  authTag: string;
  /** SHA-256 hash of the plaintext pepper for verification (hex-encoded) */
  pepperHash: string;
  /**
   * Fields outside the wrapping, put there by other subsystems — e.g.
   * `minServerVersion`, written by `version-guard.ts` for the desktop shell's
   * pre-launch check. They belong to the instance, not to one wrapping, so
   * every rewrap carries them across (see `KEY_WRAPPER_FIELDS`).
   */
  [field: string]: unknown;
}

/** The logger a caller may hand in. */
export interface DbKeyLog {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

// ============================================================================
// Constants
// ============================================================================

/** Encryption algorithm — AES-256 in GCM mode for authenticated encryption */
export const ALGORITHM = 'aes-256-gcm';

/** AES-256 key length in bytes (256 bits) */
export const KEY_LENGTH = 32;

/** GCM initialization vector length in bytes (128 bits) */
export const IV_LENGTH = 16;

/** PBKDF2 salt length in bytes (256 bits) */
export const SALT_LENGTH = 32;

/** PBKDF2 iteration count — upgraded from 100k in pepper-vault to 600k */
export const PBKDF2_ITERATIONS = 600000;

/** PBKDF2 digest algorithm */
export const PBKDF2_DIGEST = 'sha256';

/**
 * Internal passphrase used when the user opts out of setting a custom one.
 * Matches the convention from pepper-vault.ts.
 */
export const INTERNAL_PASSPHRASE = '__quilltap_no_passphrase__';

/**
 * The instance's one and only .dbkey file.
 *
 * There is a single pepper per instance, wrapped once here. Every database —
 * main, LLM logs, and mount index — opens with it. Quilltap once wrote a second
 * copy at `quilltap-llm-logs.dbkey`, the remnant of a per-database-key design
 * that was never built; nothing ever read it, and it could hold a stale
 * wrapping, so the write was removed in 4.8.1. Instances that changed a
 * passphrase before then may still have that file on disk; it is inert and safe
 * to delete.
 */
export const DBKEY_FILENAME = 'quilltap.dbkey';

/**
 * The fields that make up the wrapped key itself — exactly what
 * `wrapPepper` produces. Anything else in the file is carried across a
 * rewrap.
 */
export const KEY_WRAPPER_FIELDS: ReadonlySet<string> = new Set([
  'version',
  'algorithm',
  'kdf',
  'kdfIterations',
  'kdfDigest',
  'salt',
  'iv',
  'ciphertext',
  'authTag',
  'pepperHash',
]);

// ============================================================================
// Paths and file I/O
// ============================================================================

/** The key file inside a data directory. */
export function dbKeyPathFor(dataDir: string): string {
  return path.join(dataDir, DBKEY_FILENAME);
}

/**
 * Read and parse a .dbkey JSON file from disk.
 *
 * Returns null when the file does not exist. Throws when it exists but cannot
 * be read or parsed; the server's caller turns that into null and logs it.
 *
 * Strips the legacy `hasPassphrase` field in passing — it leaks whether a
 * user passphrase was set — and rewrites the file without it.
 *
 * @param filePath - Absolute path to the .dbkey file
 */
export function readDbKeyFile(filePath: string, log?: DbKeyLog): DbKeyFileData | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  const raw = JSON.parse(content);

  // Strip legacy hasPassphrase field if present — it leaks whether a
  // user passphrase was set. Rewrite the file without it.
  if ('hasPassphrase' in raw) {
    log?.info('Stripping legacy hasPassphrase flag from .dbkey file', { path: filePath });
    delete raw.hasPassphrase;
    const cleaned = JSON.stringify(raw, null, 2);
    fs.writeFileSync(filePath, cleaned, { mode: 0o600 });
  }

  const data = raw as DbKeyFileData;

  return data;
}

/**
 * Write a DbKeyFileData structure to disk as formatted JSON.
 *
 * Sets file permissions to 0o600 (owner read/write only) for security.
 * Creates the parent directory if it doesn't exist.
 *
 * @param filePath - Absolute path to write the .dbkey file
 * @param data - The DbKeyFileData structure to serialize
 */
export function writeDbKeyFile(filePath: string, data: DbKeyFileData): void {

  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const content = JSON.stringify(data, null, 2);
  fs.writeFileSync(filePath, content, { mode: 0o600 });
}

// ============================================================================
// Wrap and unwrap
// ============================================================================

/** Wrap a pepper with a passphrase: a fresh salt and IV, the write parameters. */
export function wrapPepper(pepper: string, passphrase: string): DbKeyFileData {
  const bundle = encryptPepperWithParams(pepper, passphrase, {
    algorithm: ALGORITHM,
    keyLength: KEY_LENGTH,
    ivLength: IV_LENGTH,
    saltLength: SALT_LENGTH,
    kdfIterations: PBKDF2_ITERATIONS,
    kdfDigest: PBKDF2_DIGEST,
  });
  return {
    version: 1,
    algorithm: ALGORITHM,
    kdf: 'pbkdf2',
    kdfIterations: PBKDF2_ITERATIONS,
    kdfDigest: PBKDF2_DIGEST,
    ...bundle,
    pepperHash: hashPepper(pepper),
  };
}

/**
 * Wrap the pepper afresh, copying every field outside `KEY_WRAPPER_FIELDS`
 * from the file on disk (if any) so a rewrap never drops `minServerVersion`
 * or any other field another subsystem put there.
 */
export function rewrapDbKey(
  existing: DbKeyFileData | null,
  pepper: string,
  passphrase: string,
  log?: DbKeyLog
): DbKeyFileData {
  const fresh = wrapPepper(pepper, passphrase);
  if (!existing) {
    return fresh;
  }
  const kept: string[] = [];
  for (const [field, value] of Object.entries(existing)) {
    if (!KEY_WRAPPER_FIELDS.has(field)) {
      fresh[field] = value;
      kept.push(field);
    }
  }
  log?.debug('Rewrapped pepper, keeping fields outside the wrapping', { kept });
  return fresh;
}

/**
 * Decrypt the pepper from a .dbkey file using the given passphrase, without
 * checking it against `pepperHash`. The cryptographic params (algorithm,
 * iterations, digest) are read from the file itself so older files keep
 * decrypting after future param upgrades. Null on any failure, a tag that
 * is not 16 bytes included.
 *
 * The server uses this where it reports a wrong passphrase and a hash
 * mismatch separately; everything else uses `unwrapPepper`.
 */
export function decryptPepperFromFile(data: DbKeyFileData, passphrase: string): string | null {
  const params: PepperCryptoParams = {
    algorithm: data.algorithm,
    keyLength: KEY_LENGTH,
    ivLength: IV_LENGTH,
    saltLength: SALT_LENGTH,
    kdfIterations: data.kdfIterations,
    kdfDigest: data.kdfDigest,
  };
  return decryptPepperWithParams(data, passphrase, params);
}

/**
 * Unwrap the pepper: decrypt it and check it against the file's
 * `pepperHash`. Null on a wrong passphrase, a damaged file, or a pepper
 * whose hash does not match the one recorded beside it.
 */
export function unwrapPepper(data: DbKeyFileData, passphrase: string): string | null {
  const pepper = decryptPepperFromFile(data, passphrase);
  if (pepper === null || hashPepper(pepper) !== data.pepperHash) {
    return null;
  }
  return pepper;
}
