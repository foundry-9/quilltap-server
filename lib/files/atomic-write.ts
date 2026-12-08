/**
 * Write a file whole or not at all.
 *
 * The one door for "replace this file's contents so that a crash, a full disk
 * or a refused write never leaves half of it": persistent state files (the
 * plugin registry, the theme index and registry cache, the optimize gate, a
 * sync manifest), a sync run's documents, a forced overwrite in a
 * folder-backed store.
 *
 * The rules:
 * - The bytes go to a temporary file beside the target,
 *   `.<basename>.<randomUUID()><tempSuffix>`, created with `wx` so it never
 *   lands on a file already there. Beside the target, so the rename never
 *   crosses a device.
 * - The temporary file is flushed to disk before the rename (`fsync`, on by
 *   default; a caller that re-reads its bytes and wants the speed opts out).
 * - With `expectSha256`, the temporary file is read back and the rename is
 *   refused on a mismatch, with an {@link AtomicWriteChecksumError}; the
 *   target is untouched.
 * - On any failure the temporary file is removed and the error is rethrown;
 *   the target is whatever it was before. On success nothing is left beside
 *   the target.
 * - `mode` is the new file's permission bits (before the umask), as for
 *   `fs.open`. A replaced file takes the new file's bits, not the old one's.
 * - The parent directory must exist; the caller makes it.
 *
 * A crash between the write and the rename leaves the old file and a stray
 * temporary file (a dot-file), never a truncated target.
 *
 * Server-only: touches the disk.
 *
 * @module files/atomic-write
 */

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { sha256OfBuffer } from '@/lib/utils/sha256';

export interface AtomicWriteOptions {
  /** Flush the temporary file to disk before the rename. Default true. */
  fsync?: boolean;
  /** Permission bits for the new file (before the umask). Default 0o666. */
  mode?: number;
  /** Suffix of the temporary file's name. Default `.qtwrite`. */
  tempSuffix?: string;
  /** Re-read the temporary file and refuse to rename on a mismatch. */
  expectSha256?: string;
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

const DEFAULT_TEMP_SUFFIX = '.qtwrite';
const DEFAULT_MODE = 0o666;
const LOG_MODULE = 'files:atomic-write';

/** The temporary file for one write to `target`. */
function tempPathFor(target: string, tempSuffix: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}${tempSuffix}`);
}

function sizeOf(data: string | Uint8Array): number {
  return typeof data === 'string' ? Buffer.byteLength(data, 'utf8') : data.byteLength;
}

function logFailure(target: string, temp: string, err: unknown): void {
  logger.debug('Atomic write failed; the target is untouched and the temporary file removed', {
    module: LOG_MODULE,
    target,
    temp,
    error: err instanceof Error ? err.message : String(err),
  });
}

/** Write `data` to `target` through a temporary file and a rename. */
export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const { fsync = true, mode = DEFAULT_MODE, tempSuffix = DEFAULT_TEMP_SUFFIX, expectSha256 } = options;
  const temp = tempPathFor(target, tempSuffix);
  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(temp, 'wx', mode);
    await handle.writeFile(data);
    if (fsync) await handle.sync();
    const opened = handle;
    handle = undefined;
    await opened.close();
    if (expectSha256 !== undefined) {
      const found = sha256OfBuffer(await fs.promises.readFile(temp));
      if (found !== expectSha256) throw new AtomicWriteChecksumError(target, expectSha256, found);
    }
    await fs.promises.rename(temp, target);
  } catch (err) {
    if (handle) await handle.close().catch(() => undefined);
    await fs.promises.rm(temp, { force: true }).catch(() => undefined);
    logFailure(target, temp, err);
    throw err;
  }
  logger.debug('Atomic write', { module: LOG_MODULE, target, bytes: sizeOf(data), fsync });
}

/** {@link writeFileAtomic}, blocking. For startup paths that cannot await. */
export function writeFileAtomicSync(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  const { fsync = true, mode = DEFAULT_MODE, tempSuffix = DEFAULT_TEMP_SUFFIX, expectSha256 } = options;
  const temp = tempPathFor(target, tempSuffix);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, 'wx', mode);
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
    logFailure(target, temp, err);
    throw err;
  }
  logger.debug('Atomic write', { module: LOG_MODULE, target, bytes: sizeOf(data), fsync });
}
