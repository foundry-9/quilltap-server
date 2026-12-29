/**
 * The disk half of the applier: bytes, sidecars, directories, timestamps.
 *
 * Every write is temp-then-rename, so an interrupted run leaves either the
 * previous file or the new one and never a truncated document the next run
 * would read as an edit. Every path is re-resolved against the target and
 * refused if it escapes — the store's own paths are the input here, and a
 * `..` or an absolute segment in one of them must not be able to write outside
 * the directory the operator named.
 *
 * And no change is made to a file that is not the one the walk read (the
 * `expected…` fields of the action, {@link assertAsWalked}): what was saved on
 * disk during the run stays, the action fails, and the next run sees the edit.
 * The look and the change are two calls, so a save between them is still lost;
 * Node has none that does both.
 *
 * @module mount-index/sync/apply-disk
 */

import { promises as fs } from 'fs';
import path from 'path';
import { logger } from '@/lib/logger';
import { writeFileAtomic } from '@/lib/files/atomic-write';
import { isAsSeen, unlinkIfAsSeen, type SeenOnDisk } from '@/lib/mount-index/move-file-on-disk';
import { locateEntry, PathOutsideBaseError, resolveInsideSync } from '@/lib/paths/resolve-inside';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { renderSidecar, sidecarPathFor } from './sidecar';
import { DISK_TEMP_SUFFIX, type SyncAction, type WalkedFile } from './types';

export class DiskPathEscapeError extends Error {
  constructor(relativePath: string) {
    super(`Refusing to touch ${relativePath}: it resolves outside the target directory`);
    this.name = 'DiskPathEscapeError';
  }
}

/** A disk-side change whose target is not what the walk read any more. Nothing was changed. */
export class DiskRaceError extends Error {
  constructor(relativePath: string) {
    super(`${relativePath} changed on disk while the sync was running. It was left as it is`);
    this.name = 'DiskRaceError';
  }
}

/** Resolve a relative path inside the target, refusing anything that escapes. */
export function resolveInTarget(targetPath: string, relativePath: string): string {
  // Symlinks are resolved before the comparison, so a link inside the target
  // cannot carry a write outside it.
  try {
    return resolveInsideSync(targetPath, relativePath, { realpath: true });
  } catch (err) {
    if (err instanceof PathOutsideBaseError) {
      logger.debug('Sync refused a path outside the target', { targetPath, relativePath, reason: err.reason });
      throw new DiskPathEscapeError(relativePath);
    }
    throw err;
  }
}

/**
 * {@link resolveInTarget} for a write, a removal or a new directory, which act
 * on the directory entry (every write is temp-then-rename). The entry itself
 * must be in the target: a linked folder can leave it and hold a link that
 * leads back in.
 */
async function resolveEntryInTarget(targetPath: string, relativePath: string): Promise<string> {
  const absolute = resolveInTarget(targetPath, relativePath);
  if (!(await locateEntry(targetPath, absolute)).inside) {
    logger.warn('Sync refused to change a directory entry outside the target', { relativePath });
    throw new DiskPathEscapeError(relativePath);
  }
  return absolute;
}

/**
 * Whether the target is there. A path that exists but is not a directory is
 * reported as absent here and refused by {@link ensureTargetDirectory}; under
 * `--dry-run` there is nothing to refuse, because nothing will be written.
 */
export async function targetExists(targetPath: string): Promise<boolean> {
  const stat = await fs.stat(targetPath).catch(() => null);
  return stat !== null && stat.isDirectory();
}

export async function ensureTargetDirectory(targetPath: string): Promise<void> {
  const stat = await fs.stat(targetPath).catch(() => null);
  if (stat && !stat.isDirectory()) {
    throw new Error(`${targetPath} exists and is not a directory`);
  }
  if (!stat) await fs.mkdir(targetPath, { recursive: true });
}

/** Read one file's bytes from the target, refusing a path that escapes it. */
export async function readDiskFile(targetPath: string, relativePath: string): Promise<Buffer> {
  const absolute = resolveInTarget(targetPath, relativePath);
  return fs.readFile(absolute);
}

/** Look at the entry itself; null when nothing is at the path. */
async function entryAt(absolute: string): Promise<SeenOnDisk['entry'] | null> {
  try {
    return await fs.lstat(absolute, { bigint: true });
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return null;
    throw err;
  }
}

/** The file at a path, looked at before and after its bytes are read; null when nothing is there. */
async function readAsSeen(absolute: string, relativePath: string): Promise<{ seen: SeenOnDisk; sha256: string } | null> {
  const entry = await entryAt(absolute);
  if (!entry) return null;
  // The walk takes plain files only, so a link or a folder came later.
  if (!entry.isFile()) throw new DiskRaceError(relativePath);
  const seen: SeenOnDisk = { entry, file: entry };
  const sha256 = sha256OfBuffer(await fs.readFile(absolute));
  const after = await entryAt(absolute);
  if (!after || !isAsSeen({ entry: after, file: after }, seen)) throw new DiskRaceError(relativePath);
  return { seen, sha256 };
}

/**
 * Refuse unless the path holds what the walk read there: `expected`, or nothing
 * when that is undefined. A file that already holds `writing`, the bytes about
 * to be written, is no loss and is let through.
 */
async function assertAsWalked(
  absolute: string,
  relativePath: string,
  expected: WalkedFile | undefined,
  writing?: Buffer
): Promise<void> {
  const found = await readAsSeen(absolute, relativePath);
  if (found?.sha256 === expected?.sha256) return;
  if (found && writing && found.sha256 === sha256OfBuffer(writing)) return;
  logger.debug('[Sync] A file on disk is not what the walk read', {
    relativePath, expected: expected?.sha256 ?? null, found: found?.sha256 ?? null,
  });
  throw new DiskRaceError(relativePath);
}

/**
 * Where a file the walk read is written. The store may spell its name in other
 * letter case; on a disk that tells the two apart, the file is where the walk
 * found it, and nothing is at the store's spelling.
 */
async function spellingOnDisk(targetPath: string, relativePath: string, walked: WalkedFile | undefined): Promise<string> {
  if (!walked || walked.relativePath === relativePath) return relativePath;
  return (await entryAt(resolveInTarget(targetPath, relativePath))) ? relativePath : walked.relativePath;
}

/**
 * Write bytes atomically and stamp the file's clocks. `expected` is what the
 * walk read at the path, undefined for nothing ({@link assertAsWalked}); it is
 * asked for last, just before the new file takes the name.
 */
export async function writeDiskFile(
  targetPath: string,
  askedPath: string,
  bytes: Buffer,
  times: { lastModified?: string; createdAt?: string | null },
  expected: WalkedFile | undefined
): Promise<void> {
  const relativePath = await spellingOnDisk(targetPath, askedPath, expected);
  const absolute = await resolveEntryInTarget(targetPath, relativePath);
  await fs.mkdir(path.dirname(absolute), { recursive: true });

  // The temporary name keeps DISK_TEMP_SUFFIX, so a walk never reads an
  // interrupted write as a document.
  await writeFileAtomic(absolute, bytes, {
    tempSuffix: DISK_TEMP_SUFFIX,
    beforeRename: () => assertAsWalked(absolute, relativePath, expected, bytes),
  });
  await applyDiskTimes(absolute, times);
}

/**
 * Set a path's clocks.
 *
 * Node cannot set birthtime on any platform. On macOS (APFS and HFS+) the
 * kernel *lowers* birthtime to match when `utimes` sets an mtime earlier than
 * the current birthtime, so a two-step — creation date first, then the real
 * mtime — makes Finder and `stat` agree. On Linux birthtime is immutable from
 * user space and on Windows Node has no `SetFileTime`; there the first step is
 * simply a redundant `utimes` and the manifest carries the value instead, so
 * the *comparison* stays right even where the *display* cannot.
 */
export async function applyDiskTimes(
  absolutePath: string,
  times: { lastModified?: string; createdAt?: string | null }
): Promise<void> {
  const created = times.createdAt ? new Date(times.createdAt) : null;
  const modified = times.lastModified ? new Date(times.lastModified) : null;

  if (created && !Number.isNaN(created.getTime())) {
    await fs.utimes(absolutePath, created, created).catch(() => {});
  }
  if (modified && !Number.isNaN(modified.getTime())) {
    await fs.utimes(absolutePath, modified, modified);
  }
}

/** True when this platform can be made to report the birthtime we ask for. */
export function birthtimeIsSettable(): boolean {
  return process.platform === 'darwin';
}

export async function makeDiskDirectory(
  targetPath: string,
  relativePath: string,
  times: { lastModified?: string; createdAt?: string | null }
): Promise<void> {
  const absolute = await resolveEntryInTarget(targetPath, relativePath);
  await fs.mkdir(absolute, { recursive: true });
  await applyDiskTimes(absolute, times);
}

/**
 * Remove a file and the sidecar that belongs to it — a caption with no image
 * is litter, and on the next run it would read as an orphan warning forever.
 *
 * Both are compared with what the walk read before either goes, so an edit of
 * one keeps both. One that has gone already is no failure. A sidecar the walk
 * could not take (`held`) stays.
 */
export async function removeDiskFile(
  targetPath: string,
  relativePath: string,
  { file, sidecar }: { file: WalkedFile | undefined; sidecar: WalkedFile | 'held' | undefined }
): Promise<void> {
  const removeFile = await removalAsWalked(targetPath, relativePath, file);
  const removeSidecar = sidecar === 'held'
    ? null
    : await removalAsWalked(targetPath, sidecar?.relativePath ?? sidecarPathFor(relativePath), sidecar);
  await removeFile?.();
  await removeSidecar?.();
}

/** The removal of a file that is as the walk read it; null when nothing is there. */
async function removalAsWalked(
  targetPath: string,
  relativePath: string,
  expected: WalkedFile | undefined
): Promise<(() => Promise<void>) | null> {
  const absolute = await resolveEntryInTarget(targetPath, relativePath);
  const found = await readAsSeen(absolute, relativePath);
  if (!found) return null;
  if (found.sha256 !== expected?.sha256) throw new DiskRaceError(relativePath);
  return async () => {
    if ((await unlinkIfAsSeen(absolute, found.seen)) === 'changed') throw new DiskRaceError(relativePath);
  };
}

/**
 * Remove a directory, non-recursively — a directory that is not empty fails
 * loudly rather than taking unplanned content with it.
 */
export async function removeDiskDirectory(targetPath: string, relativePath: string): Promise<void> {
  const absolute = await resolveEntryInTarget(targetPath, relativePath);
  try {
    await fs.rmdir(absolute);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    throw err;
  }
}

/** Write (or remove) a binary's sidecar, if it is still what the walk read. An empty description removes it. */
export async function writeDiskSidecar(
  targetPath: string,
  partnerRelativePath: string,
  description: string,
  descriptionUpdatedAt: string | undefined,
  expected: WalkedFile | undefined
): Promise<void> {
  const relativePath = expected?.relativePath ?? sidecarPathFor(partnerRelativePath);
  const body = renderSidecar(description);
  if (body.length === 0) {
    await (await removalAsWalked(targetPath, relativePath, expected))?.();
    return;
  }
  await writeDiskFile(targetPath, relativePath, Buffer.from(body, 'utf-8'), {
    lastModified: descriptionUpdatedAt,
  }, expected);
}

/** Apply one disk-side action. Bytes, where needed, are supplied by the caller. */
export async function applyDiskAction(
  targetPath: string,
  action: SyncAction,
  bytes: Buffer | null
): Promise<void> {
  switch (action.kind) {
    case 'mkdir':
      await makeDiskDirectory(targetPath, action.relativePath, action);
      return;
    case 'create':
    case 'modify':
      if (!bytes) throw new Error(`No bytes supplied for ${action.kind} ${action.relativePath}`);
      await writeDiskFile(targetPath, action.relativePath, bytes, action, action.expectedOnDisk);
      return;
    case 'touch': {
      const absolute = resolveInTarget(targetPath, action.relativePath);
      await assertAsWalked(absolute, action.relativePath, action.expectedOnDisk);
      await applyDiskTimes(absolute, action);
      return;
    }
    case 'describe':
      if (action.expectedSidecar === 'held') throw new DiskRaceError(sidecarPathFor(action.relativePath));
      await writeDiskSidecar(
        targetPath, action.relativePath, action.description ?? '', action.lastModified, action.expectedSidecar
      );
      return;
    case 'delete':
      await removeDiskFile(targetPath, action.relativePath, { file: action.expectedOnDisk, sidecar: action.expectedSidecar });
      return;
    case 'rmdir':
      await removeDiskDirectory(targetPath, action.relativePath);
      return;
    default:
      logger.debug('[Sync] Disk applier ignoring action', { kind: action.kind });
  }
}
