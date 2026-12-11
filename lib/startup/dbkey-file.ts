/**
 * The `.dbkey` file core: the format, the wrap and the unwrap, and the one
 * way the file is written, for the server and the CLI alike.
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
 * Every write of the key file goes through `writeDbKeyFileContent`, which
 * replaces it atomically (#562): a write cut short by a crash, a full disk or
 * a power loss leaves the whole old file, never a truncated one, so the
 * databases still open.
 *
 * Functions that log take an optional `log`; left out, nothing is logged.
 */

import fs from 'fs';
import path from 'path';
import { getErrorMessage } from '@/lib/error-utils';
import {
  AtomicWriteOwnerError,
  writeFileAtomicSyncCore,
  writeFileInPlaceSync,
} from '@/lib/files/atomic-write-core';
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
 * user passphrase was set — and rewrites the file without it. The rewrite is
 * a clean-up: when it cannot be written (a full disk) the file is left as it
 * was, the failure is logged, and the read still answers with what it parsed.
 * With `readOnly` (the CLI's reads, which never write without `--write`) the
 * flag is dropped from what is returned and the file is not rewritten.
 *
 * @param filePath - Absolute path to the .dbkey file
 * @param options.readOnly - Skip the rewrite; the file on disk is not touched
 */
export function readDbKeyFile(
  filePath: string,
  log?: DbKeyLog,
  options: { readOnly?: boolean } = {},
): DbKeyFileData | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  const raw = JSON.parse(content);

  // Strip legacy hasPassphrase field if present — it leaks whether a
  // user passphrase was set. Rewrite the file without it.
  if ('hasPassphrase' in raw) {
    delete raw.hasPassphrase;
    if (options.readOnly) {
      // A read-only caller (the CLI) leaves the file as it is: its reads may
      // not write, and `restore-key` backs the file up byte for byte.
      return raw as DbKeyFileData;
    }
    log?.info('Stripping legacy hasPassphrase flag from .dbkey file', { path: filePath });
    const cleaned = JSON.stringify(raw, null, 2);
    try {
      writeDbKeyFileContent(filePath, cleaned, log);
    } catch (error) {
      // A failed write leaves the file whole (flag and all), so the data
      // parsed above is still what is on disk, less the flag; the read
      // answers with it rather than failing over a clean-up. The error names
      // the path, never the content.
      log?.warn('Could not rewrite the .dbkey file without the legacy flag; it is left as it was', {
        path: filePath,
        error: getErrorMessage(error),
      });
    }
  }

  const data = raw as DbKeyFileData;

  return data;
}

/**
 * Write a DbKeyFileData structure to disk as formatted JSON.
 *
 * The bytes are exactly `JSON.stringify(data, null, 2)`, written through
 * {@link writeDbKeyFileContent} (atomic where the file's place allows it,
 * mode 0o600, owner kept). Creates the parent directory if it doesn't exist.
 *
 * @param filePath - Absolute path to write the .dbkey file
 * @param data - The DbKeyFileData structure to serialize
 * @param log - Where the write's debug line and any warning go
 */
export function writeDbKeyFile(filePath: string, data: DbKeyFileData, log?: DbKeyLog): void {

  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  writeDbKeyFileContent(filePath, JSON.stringify(data, null, 2), log);
}

/** Linux's limit on links followed in one path (MAXSYMLINKS); a longer chain is a loop. */
const MAX_SYMLINK_HOPS = 40;

/** What a write to the key file replaces: the file, and its stats if it exists. */
interface KeyFileWriteTarget {
  target: string;
  existing: fs.Stats | null;
}

/**
 * The file a write to `filePath` replaces.
 *
 * A plain file, or nothing yet: `filePath` itself. A symlink: the file it
 * points to, followed link by link. A relative link is read against the real
 * path of the folder that holds it, as the kernel reads it, so a link inside
 * a symlinked folder (`inst -> real/data`, `real/data/quilltap.dbkey ->
 * ../keys/k`) lands on `real/keys/k`; if that folder does not exist yet, its
 * path as written is used. The old in-place write went through a link to its
 * target and left the link alone, so a key file someone keeps elsewhere
 * stayed there; a rename onto the link would instead replace the link with a
 * plain file. Renaming over the target keeps the link. A link that points at
 * nothing yet gives its target, which the write creates, as before.
 */
function keyFileWriteTarget(filePath: string): KeyFileWriteTarget {
  let current = filePath;
  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop++) {
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { target: current, existing: null };
      throw error;
    }
    if (!stats.isSymbolicLink()) return { target: current, existing: stats };
    const link = fs.readlinkSync(current);
    current = path.resolve(realFolderOf(current), link);
  }
  throw Object.assign(new Error(`ELOOP: too many symbolic links, ${filePath}`), { code: 'ELOOP' });
}

/** The real path of the folder holding `file`, or the folder as written if it does not exist. */
function realFolderOf(file: string): string {
  const folder = path.dirname(file);
  try {
    return fs.realpathSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return folder;
    throw error;
  }
}

/**
 * The owner to give the replacement: the existing file's, when it differs
 * from this process's effective ids (`sudo quilltap instances restore-key`,
 * `docker exec -u 0`). A rename would otherwise hand the key file to whoever
 * wrote it, and a root-owned 0600 key file locks the server out. POSIX only.
 */
function ownerToKeep(existing: fs.Stats | null): { uid: number; gid: number } | undefined {
  if (!existing || typeof process.geteuid !== 'function' || typeof process.getegid !== 'function') {
    return undefined;
  }
  if (existing.uid === process.geteuid() && existing.gid === process.getegid()) return undefined;
  return { uid: existing.uid, gid: existing.gid };
}

/**
 * The failures that mean the key file's place does not allow a rename: a key
 * file bind-mounted on its own (EBUSY, EXDEV), a folder the process may not
 * write that holds a file it may (EACCES, EPERM), a file another process
 * holds open on Windows (EBUSY, EPERM), a read-only mount (EROFS), or an
 * owner that cannot be kept. Only these fall back to the in-place write.
 * Anything else (ENOSPC, EIO, EMFILE, a checksum mismatch, ...) leaves the
 * old file whole and is thrown: an in-place write on a full disk is the very
 * defect #562 fixed.
 */
const IN_PLACE_FALLBACK_CODES: ReadonlySet<string> = new Set(['EBUSY', 'EXDEV', 'EACCES', 'EPERM', 'EROFS']);

function allowsInPlaceFallback(error: unknown): boolean {
  if (error instanceof AtomicWriteOwnerError) return true;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code !== undefined && IN_PLACE_FALLBACK_CODES.has(code);
}

/**
 * Replace the key file's bytes: the one way the key file is written
 * (`writeDbKeyFile`, the legacy-flag rewrite above, and the CLI's
 * `restore-key` backup and put-back).
 *
 * Every set-up whose key-file writes worked before keeps working, and every
 * set-up where they were refused is still refused. Step by step:
 * 1. Find the file to replace (through a symlink; see `keyFileWriteTarget`).
 * 2. If it exists and this process may not write it (`access W_OK`), refuse
 *    with that error: a rename needs no write permission on the file, so
 *    without this a key file made read-only on purpose would be replaced.
 * 3. Note its owner, to keep (see `ownerToKeep`).
 * 4. The safe write, through the atomic-write core: `.<name>.<uuid>.qtwrite`
 *    beside it, created exclusively, set to exactly 0o600 (`fchmod`), given
 *    the old owner (`fchown`) if it differs, written, flushed (`fsync`),
 *    renamed over the key file, and the folder flushed (best effort). At
 *    every instant the path holds the whole old file or the whole new one.
 *    The dot-name never ends in `.dbkey` and is never read as a key file or
 *    taken for a `restore-key` backup (`<name>.bak-<stamp>`). On a failure
 *    the temporary file is removed.
 * 5. Only if the key file exists and step 4 failed in a way that means a
 *    rename is impossible here (`allowsInPlaceFallback`): the old write, in
 *    place, plus an `fsync`, keeping its owner and mode, with one warning
 *    that this write was not crash-safe. If that fails, its error is thrown.
 * Errors name the path and the system error, never the content.
 */
export function writeDbKeyFileContent(filePath: string, content: string | Uint8Array, log?: DbKeyLog): void {
  const { target, existing } = keyFileWriteTarget(filePath);
  if (existing) {
    fs.accessSync(target, fs.constants.W_OK);
  }
  try {
    writeFileAtomicSyncCore(target, content, {
      mode: 0o600,
      exactMode: true,
      owner: ownerToKeep(existing),
      fsync: true,
      syncDirectory: true,
      log,
    });
  } catch (error) {
    if (!existing || !allowsInPlaceFallback(error)) throw error;
    writeFileInPlaceSync(target, content);
    log?.warn('The key file was written in place, not crash-safe: it cannot be replaced by a rename where it is', {
      path: target,
      code: (error as NodeJS.ErrnoException).code,
    });
  }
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
