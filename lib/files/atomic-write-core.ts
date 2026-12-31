/**
 * Write a file whole or not at all: the body of the atomic-write door.
 *
 * `lib/files/atomic-write.ts` is the door the server's code calls; it binds
 * the server's logger to the functions here and adds nothing else. This file
 * imports only Node built-ins and pure `lib/` helpers, never the logger, so
 * the CLI's core bundle (`lib/cli-core/`) can carry it: the key file's write
 * (`lib/startup/dbkey-file.ts`) goes through it on both sides
 * (refactor-4-17-instance-core.md §6 Phase 11). Logging is through an
 * optional `log`; left out, nothing is logged.
 *
 * The rules:
 * - The bytes go to a temporary file beside the target,
 *   `.<basename>.<randomUUID()><tempSuffix>`, created with `wx` so it never
 *   lands on a file already there, and with `mode` from the start (never
 *   created wider and narrowed after). Beside the target, so the rename never
 *   crosses a device.
 * - The temporary file is flushed to disk before the rename (`fsync`, on by
 *   default; a caller that re-reads its bytes and wants the speed opts out).
 * - With `expectSha256`, the temporary file is read back and the rename is
 *   refused on a mismatch, with an {@link AtomicWriteChecksumError}; the
 *   target is untouched.
 * - On any failure the temporary file is removed and the error is rethrown;
 *   the target is whatever it was before. On success nothing is left beside
 *   the target.
 * - With `syncDirectory` (off by default), the folder is flushed after the
 *   rename, so the new name itself survives a power loss. Best effort: a
 *   platform that cannot open or flush a folder (Windows) is logged at debug
 *   and never fails the write, because by then the rename has happened.
 * - With `beforeRename` (the awaiting write only), the function runs when the
 *   temporary file is ready, as the last thing before the rename; if it
 *   throws, nothing is renamed. It is for a last look at the target
 *   (`lib/files/json-store.ts`), and is given the temporary file's path for
 *   what has to be set on the new file before anyone sees it
 *   (`lib/mount-index/disk-write.ts`).
 * - `mode` is the new file's permission bits (before the umask), as for
 *   `fs.open`. A replaced file takes the new file's bits, not the old one's.
 *   With `exactMode` (off by default) the temporary file is set to exactly
 *   `mode` (`fchmod`) whatever the umask; only the key file asks for it,
 *   since for anyone else it could loosen a file a strict umask tightens.
 * - With `owner` (off by default) the temporary file is given that uid and
 *   gid (`fchown`) before the rename, so a replacement keeps the old file's
 *   owner. A failed `fchown` is an {@link AtomicWriteOwnerError}; the target
 *   is untouched and the temporary file removed.
 * - The parent directory must exist; the caller makes it.
 *
 * A crash between the write and the rename leaves the old file and a stray
 * temporary file (a dot-file), never a truncated target.
 *
 * @module files/atomic-write-core
 */

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { getErrorMessage } from '@/lib/error-utils';
import { sha256OfBuffer } from '@/lib/utils/sha256';

/** The logger a caller may hand in (the server's `logger` fits). */
export interface AtomicWriteLog {
  debug(message: string, context?: Record<string, unknown>): void;
}

export interface AtomicWriteOptions {
  /** Flush the temporary file to disk before the rename. Default true. */
  fsync?: boolean;
  /** Permission bits for the new file (before the umask). Default 0o666. */
  mode?: number;
  /** Suffix of the temporary file's name. Default `.qtwrite`. */
  tempSuffix?: string;
  /** Re-read the temporary file and refuse to rename on a mismatch. */
  expectSha256?: string;
  /** Flush the folder after the rename, best effort. Default false. */
  syncDirectory?: boolean;
  /** Set the temporary file to exactly `mode` (`fchmod`), whatever the umask. Default false. */
  exactMode?: boolean;
  /** Give the temporary file this owner (`fchown`) before the rename. Default: left as created. */
  owner?: { uid: number; gid: number };
}

/** {@link AtomicWriteOptions}, and where to log. */
export interface AtomicWriteCoreOptions extends AtomicWriteOptions {
  log?: AtomicWriteLog;
}

/** What only the awaiting write takes. */
export interface AtomicWriteAwaited {
  /** Told the temporary file's path before it is made, for a caller that keeps account of the ones in use. */
  onTemp?: (temp: string) => void;
  /** Runs just before the rename; a throw leaves the target untouched. `temp` is the file about to take its name. */
  beforeRename?: (temp: string) => Promise<void>;
}

/** The temporary file did not hold the bytes asked for; the target is untouched. */
export class AtomicWriteChecksumError extends Error {
  constructor(
    readonly target: string,
    readonly expected: string,
    readonly found: string,
  ) {
    super(`Checksum mismatch after write: wrote ${expected}, found ${found} at ${target}`);
    this.name = 'AtomicWriteChecksumError';
  }
}

/**
 * The temporary file could not be given the owner asked for; nothing was
 * renamed. `code` is the system error's code (`EPERM` for a process that may
 * not give files away).
 */
export class AtomicWriteOwnerError extends Error {
  readonly code: string | undefined;
  constructor(
    readonly target: string,
    readonly cause: unknown,
  ) {
    super(`Could not give the temporary file for ${target} its owner: ${getErrorMessage(cause)}`);
    this.name = 'AtomicWriteOwnerError';
    this.code = (cause as NodeJS.ErrnoException | undefined)?.code;
  }
}

const DEFAULT_TEMP_SUFFIX = '.qtwrite';
const DEFAULT_MODE = 0o666;
const LOG_MODULE = 'files:atomic-write';

/** The temporary file for one write to `target`. */
function tempPathFor(target: string, tempSuffix: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}${tempSuffix}`);
}

/** Whether a file name is one {@link tempPathFor} makes for a write with the default suffix. */
export function isAtomicWriteTemp(name: string): boolean {
  return /^\..*\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(name.slice(0, -DEFAULT_TEMP_SUFFIX.length)) && name.endsWith(DEFAULT_TEMP_SUFFIX);
}

function sizeOf(data: string | Uint8Array): number {
  return typeof data === 'string' ? Buffer.byteLength(data, 'utf8') : data.byteLength;
}

function logFailure(log: AtomicWriteLog | undefined, target: string, temp: string, err: unknown): void {
  log?.debug('Atomic write failed; the target is untouched and the temporary file removed', {
    module: LOG_MODULE,
    target,
    temp,
    error: getErrorMessage(err),
  });
}

function logFolderNotFlushed(log: AtomicWriteLog | undefined, folder: string, err: unknown): void {
  log?.debug('Could not flush the folder after an atomic write; the file itself is written', {
    module: LOG_MODULE,
    folder,
    error: getErrorMessage(err),
  });
}

/** Flush `folder` so a rename inside it is on disk. Never throws. */
async function syncFolder(folder: string, log: AtomicWriteLog | undefined): Promise<void> {
  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(folder, 'r');
    await handle.sync();
  } catch (err) {
    logFolderNotFlushed(log, folder, err);
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

/** {@link syncFolder}, blocking. Never throws. */
function syncFolderSync(folder: string, log: AtomicWriteLog | undefined): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(folder, 'r');
    fs.fsyncSync(fd);
  } catch (err) {
    logFolderNotFlushed(log, folder, err);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Nothing depends on it; the write is done.
      }
    }
  }
}

/** Write `data` to `target` through a temporary file and a rename. */
export async function writeFileAtomicCore(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteCoreOptions & AtomicWriteAwaited = {},
): Promise<void> {
  const {
    fsync = true,
    mode = DEFAULT_MODE,
    tempSuffix = DEFAULT_TEMP_SUFFIX,
    expectSha256,
    syncDirectory = false,
    exactMode = false,
    owner,
    onTemp,
    beforeRename,
    log,
  } = options;
  const temp = tempPathFor(target, tempSuffix);
  let handle: fs.promises.FileHandle | undefined;
  onTemp?.(temp);
  try {
    handle = await fs.promises.open(temp, 'wx', mode);
    if (exactMode) await handle.chmod(mode);
    if (owner) {
      try {
        await handle.chown(owner.uid, owner.gid);
      } catch (err) {
        throw new AtomicWriteOwnerError(target, err);
      }
    }
    await handle.writeFile(data);
    if (fsync) await handle.sync();
    const opened = handle;
    handle = undefined;
    await opened.close();
    if (expectSha256 !== undefined) {
      const found = sha256OfBuffer(await fs.promises.readFile(temp));
      if (found !== expectSha256) throw new AtomicWriteChecksumError(target, expectSha256, found);
    }
    if (beforeRename) await beforeRename(temp);
    await fs.promises.rename(temp, target);
  } catch (err) {
    if (handle) await handle.close().catch(() => undefined);
    await fs.promises.rm(temp, { force: true }).catch(() => undefined);
    logFailure(log, target, temp, err);
    throw err;
  }
  if (syncDirectory) await syncFolder(path.dirname(target), log);
  log?.debug('Atomic write', { module: LOG_MODULE, target, bytes: sizeOf(data), fsync });
}

/** {@link writeFileAtomicCore}, blocking. For startup paths that cannot await. */
export function writeFileAtomicSyncCore(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteCoreOptions = {},
): void {
  const {
    fsync = true,
    mode = DEFAULT_MODE,
    tempSuffix = DEFAULT_TEMP_SUFFIX,
    expectSha256,
    syncDirectory = false,
    exactMode = false,
    owner,
    log,
  } = options;
  const temp = tempPathFor(target, tempSuffix);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, 'wx', mode);
    if (exactMode) fs.fchmodSync(fd, mode);
    if (owner) {
      try {
        fs.fchownSync(fd, owner.uid, owner.gid);
      } catch (err) {
        throw new AtomicWriteOwnerError(target, err);
      }
    }
    fs.writeFileSync(fd, data);
    if (fsync) fs.fsyncSync(fd);
    const opened = fd;
    fd = undefined;
    fs.closeSync(opened);
    if (expectSha256 !== undefined) {
      const found = sha256OfBuffer(fs.readFileSync(temp));
      if (found !== expectSha256) throw new AtomicWriteChecksumError(target, expectSha256, found);
    }
    fs.renameSync(temp, target);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Already closed or never usable; the removal below is what matters.
      }
    }
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Nothing more can be done; the original error is the one to report.
    }
    logFailure(log, target, temp, err);
    throw err;
  }
  if (syncDirectory) syncFolderSync(path.dirname(target), log);
  log?.debug('Atomic write', { module: LOG_MODULE, target, bytes: sizeOf(data), fsync });
}

/**
 * Overwrite an existing file's bytes in place, then flush them: the write
 * that was used for the key file before #562, plus an `fsync`. NOT
 * crash-safe: a write cut short leaves the file truncated. It exists only for
 * the key file's fallback (`writeDbKeyFileContent` in
 * `lib/startup/dbkey-file.ts`), where the file's place does not allow a
 * rename (a key file bind-mounted on its own, a folder the process cannot
 * write). Nothing else may call it; use the atomic write above. The file's
 * owner and mode stay as they were. Throws the system error on a failure.
 */
export function writeFileInPlaceSync(target: string, data: string | Uint8Array): void {
  const fd = fs.openSync(target, 'w');
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
