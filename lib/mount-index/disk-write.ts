/**
 * The one way a file of a folder-backed store is written over (refactor 5.1,
 * S8.P12, L162). `fs.writeFile` empties the file before it writes the first
 * byte, so a full disk, or a server that stops, left a person's own file empty
 * or half written, with the old text nowhere.
 *
 * The rule: whatever happens, the file has the old text or the new, whole.
 *
 * | The file | How it is written |
 * |---|---|
 * | Not there | An exclusive create for `createOnly`; otherwise a temporary file and a rename |
 * | One name | A temporary file beside it, renamed over it, with its permission bits, owner and creation date. A symbolic link stays a link |
 * | Several names (hard links) | In place, so that all of them keep the same bytes. A safety copy is made beside it first, and put back when the write fails, unless another program has written to the file by then |
 * | A folder that takes no new files | In place, with the old bytes held in memory and put back when the write fails |
 *
 * What cannot be replaced by a rename for another reason is written in place too,
 * with the safety copy: a file whose owner the server may not give to a new one
 * (another user's file in a shared folder), a name with no room for a longer one
 * beside it, a file that is a mount of its own (`EBUSY`), and on Windows a file
 * another program has open.
 *
 * In place, somebody who reads the file during the write can see part of it, and a
 * server that stops leaves the safety copy as the whole text: a dot-file ending
 * `.qtkeep` (`write-leftovers.ts`), which Quilltap never deletes by itself. In a folder
 * that takes no new files there is no such copy, so there a stop during the write
 * can still lose the text.
 *
 * A replaced file is a new file to the operating system. It loses its extended
 * attributes, such as Finder tags.
 *
 * `disk-write-door.test.ts` fails on a write over a file of a store that does not
 * go through here. The document-store sync has its own writer
 * (`sync/apply-disk.ts`), which replaces atomically too.
 *
 * @module mount-index/disk-write
 */

import { constants as fsConstants, promises as fs, type Stats } from 'fs';
import path from 'path';
import { getErrorMessage } from '@/lib/error-utils';
import { AtomicWriteChecksumError, AtomicWriteOwnerError, writeFileAtomic } from '@/lib/files/atomic-write';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { realpathDeepest } from '@/lib/paths/resolve-inside';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { FileOpError, type FileOpErrorCode } from './file-op-error';
import { foldDiskPath } from './same-disk-file';
import { applyDiskTimes, birthtimeIsSettable } from './sync/apply-disk';
import { noteLeftBehind, safetyCopyPathFor, saveFilesInUse } from './write-leftovers';

const logger = createServiceLogger('MountIndex:DiskWrite');

export interface WriteOverOptions {
  /** Write only where nothing is; a path that is held is the system's `EEXIST`. */
  createOnly?: boolean;
  /** Replace what is at the path itself, a symbolic link included. Without it a link is followed. */
  onEntry?: boolean;
  /**
   * A last look, just before the file is changed: when it throws, nothing has
   * been. It can be asked more than once. For a caller that goes by the file's time.
   */
  check?: () => Promise<void>;
  /**
   * Asked before a file with several names is written in place, which changes all
   * of them; when it throws, nothing has been changed. It is given the file's own
   * path, which is another one than the caller's through a symbolic link.
   */
  beforeOtherNames?: (file: string) => Promise<void>;
  /** The hash the file must have afterwards; with another one the old text stays (`AtomicWriteChecksumError`). */
  expectSha256?: string;
}

/**
 * A write in place ended with the file holding something else than its old text or
 * the new one, or nobody can say what. The safety copy stays, and the message names
 * it, by its name alone.
 */
export class FileNotAsBeforeError extends FileOpError {
  constructor(target: string, whatHappened: string, code: FileOpErrorCode, copy: string | null, readonly cause: unknown) {
    super(`${path.basename(target)} could not be saved, and ${whatHappened} ${copy === null
      ? 'Its folder takes no new files, so there is no copy of its earlier text.'
      : `Its earlier text is in the file ${path.basename(copy)}, in the same folder.`}`, code);
    this.name = 'FileNotAsBeforeError';
  }
}

/** The old text could not be put back: the file holds neither text whole. */
export class OldTextNotPutBackError extends FileNotAsBeforeError {
  constructor(target: string, copy: string | null, cause: unknown) {
    super(target, 'its earlier text could not be put back.', 'VERIFY_FAILED', copy, cause);
    this.name = 'OldTextNotPutBackError';
  }
}

/** Another program wrote into the file during the write. What was in it when that was seen is left alone. */
export class SavedMeanwhileError extends FileNotAsBeforeError {
  constructor(target: string, copy: string | null, cause: unknown) {
    super(target, 'another program wrote to it at the same moment. What was in it when Quilltap noticed was left as it is, and may be a mix of the texts.', 'CONFLICT', copy, cause);
    this.name = 'SavedMeanwhileError';
  }
}

/** The new text went into the file, and its path has another file by now, or none. */
export class ReplacedMeanwhileError extends FileNotAsBeforeError {
  constructor(target: string, copy: string | null, cause: unknown) {
    super(
      target,
      'another program moved, deleted or replaced it at the same moment. What is at its path now was left alone. The new text is in the file that was there, under any other name it has.',
      'CONFLICT', copy, cause,
    );
    this.name = 'ReplacedMeanwhileError';
  }
}

/** The file was given another name after it was looked at: a rename would leave that one with the old text. */
class NameAddedError extends Error {}

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException | null)?.code ?? '';

/** A folder that takes no new files says one of these. */
const TAKES_NO_FILES: ReadonlySet<string> = new Set(['EACCES', 'EPERM', 'EROFS']);
/** So does a file that cannot be replaced, or be given the bits or the owner of the old one, and can be written all the same. */
const CANNOT_REPLACE: ReadonlySet<string> = new Set([
  ...TAKES_NO_FILES, 'ENAMETOOLONG', 'EBUSY', 'EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL',
]);
/** What a disk answers that has no way to flush one file. */
const CANNOT_FLUSH: ReadonlySet<string> = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL']);

const cannotReplace = (err: unknown): boolean =>
  err instanceof NameAddedError || err instanceof AtomicWriteOwnerError || CANNOT_REPLACE.has(codeOf(err));

/**
 * One write at a time per path in this process, so that a second one never meets a
 * file the first is still making, and per file on disk, whatever name it is reached
 * by: two writes in place would mix. The path's turn is always taken first.
 */
const oneAtATime = createKeyedLock('mount-index.disk-write');

/** How a write over a file ended. */
export interface WrittenOver {
  /** Every name of the file has the new bytes, and not only this one. */
  inPlace: boolean;
  /** The time of the file that was written, in milliseconds, and never that of another one that has the path by now. */
  mtime: number;
}

/** What is at a path; null when nothing is. */
async function lookAt(target: string, onEntry: boolean): Promise<Stats | null> {
  try {
    return await (onEntry ? fs.lstat(target) : fs.stat(target));
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Write a file of a folder-backed store, whole or not at all; see the module
 * comment for how. The caller has asked the writers' guard, checked that the path
 * is in the store, and made its folder.
 *
 * @throws FileNotAsBeforeError when a write in place failed and was not undone: the
 *   disk refused it, or another program had written to the file; or when the path has
 *   another file after it. The safety copy stays
 * @throws FileOpError `UNSUPPORTED` for a file that may not be written, `CONFLICT` for
 *   one that another program keeps changing. Nothing has been changed
 * @throws the system's error for every other failure; the file is then as it was
 */
export async function writeOverFile(abs: string, bytes: string | Uint8Array, options: WriteOverOptions = {}): Promise<WrittenOver> {
  const { createOnly = false, onEntry = false } = options;
  const byPath = (target: string) => `path:${foldDiskPath(target)}`;
  if (createOnly) {
    return oneAtATime(byPath(abs), async () => {
      await options.check?.();
      return { inPlace: false, mtime: await createFile(abs, bytes) };
    });
  }
  // Where a link leads is where the temporary file goes, so that the link stays one.
  const target = onEntry ? abs : await realpathDeepest(abs, { left: 40, strict: true });
  return oneAtATime(byPath(target), async () => {
    for (let attempt = 1; ; attempt++) {
      const old = await lookAt(target, onEntry);
      const write = () => writeOver(target, bytes, options);
      try {
        return await (old ? oneAtATime(`${old.dev}:${old.ino}`, write) : write());
      } catch (err) {
        // Another process made the file after the look; it is written over like any other.
        if (codeOf(err) !== 'EEXIST' || attempt === ATTEMPTS) throw err;
        logger.debug('A file arrived where one was to be made; writing over it', { target, attempt });
      }
    }
  });
}

/** How often a write starts again when another program changes the file before it has begun. */
const ATTEMPTS = 3;

/** The refusal of a file that may not be written: it can be neither written in place nor replaced. */
function notWritable(target: string, { onEntry, names }: { onEntry: boolean; names: number }, cause: unknown): FileOpError {
  const why = !onEntry ? ''
    : names > 1 ? ' It has other names on disk (hard links), and a new file in its place would leave them with the old contents.'
      : ' Nor can a new file take its place.';
  logger.debug('Refused to write over a file that may not be written', { target, onEntry, names, error: getErrorMessage(cause) });
  return new FileOpError(
    `${path.basename(target)} is marked read-only, or Quilltap has no permission to change it.${why} Nothing was changed.`,
    'UNSUPPORTED',
  );
}

async function writeOver(target: string, bytes: string | Uint8Array, options: WriteOverOptions): Promise<WrittenOver> {
  const { onEntry = false, check } = options;
  // Looked at again: this write may have waited for another one.
  const found = await lookAt(target, onEntry);
  const old = found?.isFile() ? found : null;
  // A rename asks nothing of the file it replaces, and a file marked read-only is not to be saved over.
  if (old && !onEntry) {
    await fs.access(target, fsConstants.W_OK).catch((err: unknown) => {
      throw TAKES_NO_FILES.has(codeOf(err)) ? notWritable(target, { onEntry, names: old.nlink }, err) : err;
    });
  }
  if (old && old.nlink > 1) return writeInPlace(target, bytes, options);
  try {
    return { inPlace: false, mtime: await replaceWhole(target, old, bytes, options) };
  } catch (err) {
    if (!cannotReplace(err) || (found && !old)) throw err;
    logger.debug('A file cannot be replaced by a new one', { target, isThere: old !== null, code: codeOf(err), error: getErrorMessage(err) });
    if (old) return writeInPlace(target, bytes, options);
    await check?.();
    return { inPlace: false, mtime: await createFile(target, bytes) };
  }
}

/** A new file beside the old one, renamed over it. Answers its time. */
async function replaceWhole(target: string, old: Stats | null, bytes: string | Uint8Array, { check, expectSha256 }: WriteOverOptions): Promise<number> {
  const temps: string[] = [];
  let mtime = 0;
  await writeFileAtomic(target, bytes, {
    expectSha256,
    onTemp: (temp) => {
      temps.push(path.basename(temp));
      saveFilesInUse().add(path.basename(temp));
    },
    ...(old ? { mode: old.mode & 0o7777, exactMode: true } : {}),
    ...(old && process.platform !== 'win32' ? { owner: { uid: old.uid, gid: old.gid } } : {}),
    beforeRename: async (temp) => {
      // Before the rename, so that nobody sees the file with the older of the two times.
      if (old && birthtimeIsSettable()) {
        await applyDiskTimes(temp, { createdAt: old.birthtime.toISOString(), lastModified: new Date().toISOString() });
      }
      await check?.();
      if (old && ((await lookAt(target, true))?.nlink ?? 1) > 1) throw new NameAddedError('The file has another name by now');
      mtime = (await fs.stat(temp)).mtime.getTime();
    },
  }).finally(() => {
    for (const temp of temps) saveFilesInUse().delete(temp);
  });
  logger.debug('Replaced a file on disk by a new one', { target, wasThere: old !== null, bytes: bytes.length });
  return mtime;
}

/** Make a file where there is none, and answer its time. One that could not be written whole is taken away again. */
async function createFile(target: string, bytes: string | Uint8Array): Promise<number> {
  const file = await fs.open(target, 'wx');
  let mtime: number;
  try {
    await file.writeFile(bytes);
    mtime = (await file.stat()).mtime.getTime();
  } catch (err) {
    const { dev, ino } = await file.stat().catch(() => ({ dev: null, ino: null }));
    await file.close().catch(() => undefined);
    const now = await lookAt(target, true).catch(() => null);
    if (now && now.dev === dev && now.ino === ino) await fs.unlink(target).catch(() => undefined);
    logger.debug('A new file could not be written whole and was taken away', { target, error: getErrorMessage(err) });
    throw err;
  }
  await file.close();
  logger.debug('Made a file on disk', { target, bytes: bytes.length });
  return mtime;
}

/** The old text of a file about to be written in place: in a copy beside it, or in memory. */
type OldText = { copy: string; dropped?: true } | { held: Buffer };

/** The write is over, so a safety copy that is still there is a leftover now, which the store's page shows. */
function letGoOfCopy(kept: OldText | undefined): void {
  if (!kept || !('copy' in kept)) return;
  saveFilesInUse().delete(path.basename(kept.copy));
  if (!kept.dropped) noteLeftBehind(kept.copy);
}

/**
 * The copy is written byte by byte and not cloned by the disk, so that it has room
 * of its own: a clone takes none, and the write would then need room that is not there.
 *
 * @throws when there is no room for a copy. Nothing has been touched then.
 */
async function keepOldText(target: string, file: fs.FileHandle, { mode }: Stats): Promise<OldText> {
  const copy = safetyCopyPathFor(target);
  let to: fs.FileHandle | undefined;
  // Until the write is over (`letGoOfCopy`), so that nobody takes it for one that a crash left.
  saveFilesInUse().add(path.basename(copy));
  try {
    to = await fs.open(copy, 'wx', mode & 0o7777);
    let at = 0;
    for await (const part of partsOf(file)) {
      await writeAt(to, part, at);
      at += part.length;
    }
    await flush(to);
    await to.close();
    return { copy };
  } catch (err) {
    saveFilesInUse().delete(path.basename(copy));
    if (to !== undefined) {
      await to.close().catch(() => undefined);
      await fs.rm(copy, { force: true }).catch(() => undefined);
      throw err;
    }
    if (!TAKES_NO_FILES.has(codeOf(err))) throw err;
    logger.debug('No safety copy can be made beside a file; holding its text in memory', { target, code: codeOf(err) });
    return { held: await contentOf(file) };
  }
}

/** How much of a file is read at once. */
const PART_BYTES = 1024 * 1024;

/** An open file's bytes from `from` on, whatever has been written through it. A part is good until the next one, and only the last is short. */
async function* partsOf(file: fs.FileHandle, from = 0): AsyncGenerator<Buffer> {
  const buffer = Buffer.alloc(PART_BYTES);
  for (let at = from; ; at += PART_BYTES) {
    let length = 0;
    for (let read = -1; read !== 0 && length < PART_BYTES; length += read) {
      read = (await file.read(buffer, length, PART_BYTES - length, at + length)).bytesRead;
    }
    if (length > 0) yield buffer.subarray(0, length);
    if (length < PART_BYTES) return;
  }
}

async function contentOf(file: fs.FileHandle): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of partsOf(file)) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}

/** Whether an open file holds these bytes and no others. */
async function holds(file: fs.FileHandle, bytes: Buffer): Promise<boolean> {
  let at = 0;
  for await (const part of partsOf(file)) {
    if (!part.equals(bytes.subarray(at, at + part.length))) return false;
    at += part.length;
  }
  return at === bytes.length;
}

/** Whether an open file holds the new text and after it the rest of the old one: what a write in place leaves of a longer text. */
async function holdsNewOverOld(file: fs.FileHandle, data: Buffer, kept: OldText): Promise<boolean> {
  const copy = 'copy' in kept ? await fs.open(kept.copy, 'r') : null;
  try {
    // The end of the old text first, so that the last look before the cut is at the whole length.
    const rest = copy ? partsOf(copy, data.length) : null;
    let at = data.length;
    for await (const part of partsOf(file, data.length)) {
      const old = rest ? (await rest.next()).value : 'held' in kept ? kept.held.subarray(at, at + part.length) : undefined;
      if (!old || !part.equals(old)) return false;
      at += part.length;
    }
    if (rest ? !(await rest.next()).done : 'held' in kept && at !== kept.held.length) return false;
  } finally {
    await copy?.close().catch(() => undefined);
  }
  let at = 0;
  for await (const part of partsOf(file)) {
    const own = part.subarray(0, data.length - at);
    if (!own.equals(data.subarray(at, at + own.length))) return false;
    at += part.length;
    if (at >= data.length) return true;
  }
  return data.length === 0;
}

async function writeAt(file: fs.FileHandle, bytes: Buffer, from: number): Promise<void> {
  for (let done = 0; done < bytes.length;) {
    done += (await file.write(bytes, done, bytes.length - done, from + done)).bytesWritten;
  }
}

async function flush(file: fs.FileHandle): Promise<void> {
  await file.sync().catch((err: unknown) => {
    if (!CANNOT_FLUSH.has(codeOf(err))) throw err;
  });
}

/**
 * Whether what a file holds is what a write in place leaves that stopped at any
 * point: the new bytes up to there and the old ones after it, or one of the two
 * whole. Anything else is somebody else's.
 */
function isOwnLeaving(now: Buffer, written: Buffer, old: Buffer): boolean {
  if (now.equals(written)) return true;
  if (now.length < old.length) return false;
  let same = 0;
  while (same < now.length && same < written.length && now[same] === written[same]) same++;
  return now.length === old.length ? now.subarray(same).equals(old.subarray(same)) : same === now.length;
}

/**
 * Write a file in place, by the one opening of it from the first look to the last:
 * a name can be given to another file meanwhile, by an editor that saves by a
 * rename, and that file is not this write's to change.
 */
async function writeInPlace(target: string, bytes: string | Uint8Array, options: WriteOverOptions): Promise<WrittenOver> {
  const { onEntry = false, check, beforeOtherNames } = options;
  const data = typeof bytes === 'string' ? Buffer.from(bytes, 'utf-8') : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const names = (await lookAt(target, onEntry))?.nlink ?? 1;
    if (names > 1) await beforeOtherNames?.(target);
    const file = await fs.open(target, 'r+').catch((err: unknown) => {
      throw TAKES_NO_FILES.has(codeOf(err)) ? notWritable(target, { onEntry, names }, err) : err;
    });
    let kept: OldText | undefined;
    try {
      const before = await file.stat();
      kept = await keepOldText(target, file, before);
      let isAsCopied: boolean;
      try {
        await check?.();
        const [now, there] = [await file.stat(), await lookAt(target, onEntry)];
        isAsCopied = there?.dev === before.dev && there.ino === before.ino
          && now.size === before.size && now.mtimeMs === before.mtimeMs;
      } catch (err) {
        await dropCopy(kept);
        throw err;
      }
      if (!isAsCopied) {
        await dropCopy(kept);
        logger.debug('A file was changed while its safety copy was made; starting again', { target, attempt });
        continue;
      }
      const mtime = await fillInPlace(target, file, before, data, kept, options.expectSha256);
      await assertStillAtPath(target, onEntry, before, kept);
      await dropCopy(kept);
      logger.debug('Wrote a file in place', { target, names: before.nlink, bytes: data.length, copied: 'copy' in kept });
      return { inPlace: true, mtime };
    } finally {
      letGoOfCopy(kept);
      await file.close().catch(() => undefined);
    }
  }
  throw new FileOpError(`${path.basename(target)} is being changed by another program. Nothing was written. Try again.`, 'CONFLICT');
}

/**
 * The path still leads to the file that was written. Otherwise nobody who asks for
 * the document gets the new text, and the safety copy stays.
 */
async function assertStillAtPath(target: string, onEntry: boolean, { dev, ino }: Stats, kept: OldText): Promise<void> {
  let cause: unknown = new Error('The path has another file, or none');
  try {
    const there = await lookAt(target, onEntry);
    if (there?.dev === dev && there.ino === ino) return;
  } catch (err) {
    cause = err;
  }
  const copy = 'copy' in kept ? kept.copy : null;
  logger.warn('A file was moved, deleted or replaced while it was written in place', { target, copy, error: getErrorMessage(cause) });
  throw new ReplacedMeanwhileError(target, copy, cause);
}

/**
 * The write itself. It does not empty the file first: the room it has is kept until
 * the new bytes are all there, for the old text to be put back into. It has ended
 * well only when the file has been read again and holds the new bytes. What is left
 * of a longer old text is cut off only when it is just that: another program's text
 * may be longer too. Answers the file's time, as it was before that reading.
 */
async function fillInPlace(target: string, file: fs.FileHandle, before: Stats, data: Buffer, kept: OldText, expectSha256?: string): Promise<number> {
  try {
    await file.writeFile(data);
    if (before.size > data.length && await holdsNewOverOld(file, data, kept)) await file.truncate(data.length);
    await flush(file);
    const mtime = (await file.stat()).mtime.getTime();
    const wanted = expectSha256 ?? sha256OfBuffer(data);
    if (!(await holds(file, data)) || (expectSha256 !== undefined && sha256OfBuffer(data) !== wanted)) {
      throw new AtomicWriteChecksumError(target, wanted, sha256OfBuffer(await contentOf(file)));
    }
    return mtime;
  } catch (err) {
    await putBack(target, file, before, data, kept, err);
    await dropCopy(kept);
    throw err;
  }
}

/**
 * Give the file its old text again, unless somebody else has written to it. Returns
 * only when the old text has been read back.
 *
 * @throws FileNotAsBeforeError, and the safety copy stays
 */
async function putBack(target: string, file: fs.FileHandle, before: Stats, data: Buffer, kept: OldText, cause: unknown): Promise<void> {
  const copy = 'copy' in kept ? kept.copy : null;
  try {
    const old = 'copy' in kept ? await fs.readFile(kept.copy) : kept.held;
    const left = await contentOf(file);
    if (!isOwnLeaving(left, data, old)) throw new SavedMeanwhileError(target, copy, cause);
    await writeAt(file, old, 0);
    if (left.length > old.length) {
      // Cut off only the end of the new text, and never of one that arrived just now.
      if (!(await holds(file, Buffer.concat([old, left.subarray(old.length)])))) throw new SavedMeanwhileError(target, copy, cause);
      await file.truncate(old.length);
    }
    await flush(file);
    if (!(await holds(file, old))) throw new SavedMeanwhileError(target, copy, cause);
  } catch (err) {
    logger.error('A save failed and the earlier text of the file was not put back', {
      target, copy, cause: getErrorMessage(cause), error: getErrorMessage(err),
    });
    throw err instanceof SavedMeanwhileError ? err : new OldTextNotPutBackError(target, copy, cause);
  }
  // The text is the one its reader has, so it has that text's time again.
  await file.utimes(before.atime, before.mtime).catch(() => undefined);
  logger.warn('A save failed; the earlier text of the file was put back', { target, error: getErrorMessage(cause) });
}

/** The copy has done its work: the file was read again, and holds one of its two texts whole. */
async function dropCopy(kept: OldText): Promise<void> {
  if (!('copy' in kept)) return;
  await fs.unlink(kept.copy).then(() => { kept.dropped = true; }, (err: unknown) => {
    logger.warn('The safety copy of a save that has ended could not be removed; it is not needed any more', {
      copy: kept.copy, error: getErrorMessage(err),
    });
  });
}
