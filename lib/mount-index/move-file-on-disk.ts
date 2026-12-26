/**
 * Moving a file on disk without ever replacing another.
 *
 * `fs.rename` replaces whatever file is at the destination and says nothing,
 * so a check for a free destination made before it leaves a gap: a file saved
 * there in between (by another character, or a program outside Quilltap) was
 * lost (#1109). Node has no rename that refuses a held destination. The new
 * name is therefore made by a call that does refuse one, and only then is the
 * old name removed:
 *
 * - `fs.link` gives the file its new name. It is still the same file, so its
 *   inode, dates and mode do not change.
 * - Where that cannot be done (another device, a file system without hard
 *   links), the file is copied with `COPYFILE_EXCL`, the copy is checked, and
 *   it is given the original's modification time.
 * - A symbolic link is made again at the destination, because `link` follows
 *   one on macOS and not on Linux. A relative one that goes to another folder
 *   is rewritten to lead to the same file from there (#1126). On another device
 *   the file it leads to is copied instead.
 * - A rename that changes only letter case (or Unicode form), on a disk where
 *   both spellings are one file, is a plain `fs.rename`: nothing else can be
 *   at that name.
 *
 * The old name is removed only while it is still the file that was moved. A
 * file saved there in the meantime, usually by a rename over the old one, is
 * kept, and the move is refused. So is a move whose new name another file has
 * taken over by then: removing the old name would lose the file. Those checks
 * and the removal are separate calls, as Node has no single one, so a save
 * between them is still lost: the window is narrowed to that, not closed. The copying fallback goes by the date and size
 * as well, and cannot tell a save that changes neither.
 *
 * If the old name is not removed the new one is taken back, so a failed move
 * does not leave the file in two places.
 *
 * @module mount-index/move-file-on-disk
 */

import path from 'path';
import { constants as fsConstants, promises as fs } from 'fs';
import type { BigIntStats } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { isInside, realpathDeepest } from '@/lib/paths/resolve-inside';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { FileOpError } from './file-op-error';
import { foldDiskPath } from './same-disk-file';

const logger = createServiceLogger('MountIndex:MoveFileOnDisk');

/**
 * How the file was moved, or `destination-taken` when something was at the
 * destination: nothing was changed then.
 */
export type DiskMoveOutcome = 'renamed' | 'copied' | 'destination-taken';

const errorCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

const sameInode = (a: BigIntStats, b: BigIntStats): boolean => a.dev === b.dev && a.ino === b.ino;

/**
 * True when two paths that differ only in letter case (or Unicode form) are
 * one directory entry (a disk that ignores the difference). Two names a case-sensitive disk keeps apart are
 * two entries even when they are hard links to one file.
 */
async function isSameEntryInAnotherCase(from: string, to: string): Promise<boolean> {
  if (from === to || foldDiskPath(from) !== foldDiskPath(to)) return false;
  const source = await fs.lstat(from, { bigint: true });
  const dest = await fs.lstat(to, { bigint: true }).catch(() => null);
  if (!dest || !sameInode(source, dest)) return false;
  if (source.nlink === BigInt(1)) return true;
  const [fromDir, toDir] = await Promise.all([
    fs.stat(path.dirname(from), { bigint: true }),
    fs.stat(path.dirname(to), { bigint: true }),
  ]);
  if (!sameInode(fromDir, toDir)) return false;
  if (path.basename(from) === path.basename(to)) return true;
  const names = await fs.readdir(path.dirname(from));
  return !(names.includes(path.basename(from)) && names.includes(path.basename(to)));
}

/** The same file, and not written to since: its size and modification time are as they were. */
const sameUnchanged = (a: BigIntStats, b: BigIntStats): boolean =>
  sameInode(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs;

/** Take back the new name of a move that failed, unless another file is there by now. */
async function takeBack(to: string, placed: BigIntStats): Promise<void> {
  try {
    if (!sameInode(await fs.lstat(to, { bigint: true }), placed)) {
      logger.warn('Another file replaced the one a failed move had placed; leaving it', { to });
      return;
    }
    await fs.unlink(to);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return;
    logger.error('Could not remove the new name a failed move left behind', { to, error: getErrorMessage(err) });
  }
}

const sourceChanged = (from: string) => new FileOpError(
  `${path.basename(from)} was changed while it was being moved. The newer file was left where it is, and nothing was moved.`,
  'CONFLICT'
);

const destinationReplaced = (from: string) => new FileOpError(
  `Another file was saved at the destination while ${path.basename(from)} was being moved. ` +
  `Both files were kept, and ${path.basename(from)} is still where it was.`,
  'CONFLICT'
);

/** Whether the file a copy or a new link made at `to` has been replaced since. */
const isReplaced = async (to: string, placed: BigIntStats): Promise<boolean> =>
  !sameInode(await fs.lstat(to, { bigint: true }), placed);

/**
 * Remove the old name, or take the new one (`placed`) back and throw. `refusal`
 * is given the file at the old name as it is now, and answers with the reason
 * it must stay, or null. A source that is already gone counts as a failure too: another move
 * took it first, and the file must not end up at both destinations.
 */
async function removeSource(
  from: string,
  to: string,
  placed: BigIntStats,
  refusal: (now: BigIntStats) => Promise<FileOpError | null>
): Promise<void> {
  try {
    const refused = await refusal(await fs.lstat(from, { bigint: true }));
    if (refused) throw refused;
    await fs.unlink(from);
  } catch (err) {
    logger.warn('The source of a move was not removed; undoing the move', { from, to, error: getErrorMessage(err) });
    await takeBack(to, placed);
    throw err;
  }
}

/**
 * {@link removeSource}'s question where the new name is a file of its own (a
 * copy, a symbolic link made again): `source` is the old one before the move.
 */
const refusalForCopy = (from: string, to: string, source: BigIntStats, placed: BigIntStats) =>
  async (now: BigIntStats): Promise<FileOpError | null> => {
    if (!sameUnchanged(now, source)) return sourceChanged(from);
    return (await isReplaced(to, placed)) ? destinationReplaced(from) : null;
  };

/** Copy, check the copy, and only then let the original go. `source` is `from` as it was before the move. */
async function moveByCopy(from: string, to: string, source: BigIntStats): Promise<DiskMoveOutcome> {
  const original = await fs.stat(from);
  try {
    await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL | fsConstants.COPYFILE_FICLONE);
  } catch (err) {
    if (errorCode(err) === 'EEXIST') return 'destination-taken';
    throw err;
  }
  const placed = await fs.lstat(to, { bigint: true });
  try {
    const copied = sha256OfBuffer(await fs.readFile(to));
    // Read after the copy, so an edit made during it is a mismatch, not a loss.
    const current = sha256OfBuffer(await fs.readFile(from));
    if (copied !== current) {
      if (await isReplaced(to, placed)) throw destinationReplaced(from);
      throw new FileOpError(
        `Checksum mismatch after move: source ${current} != dest ${copied}. The source was left in place.`,
        'VERIFY_FAILED'
      );
    }
  } catch (err) {
    await takeBack(to, placed);
    throw err;
  }
  try {
    await fs.utimes(to, original.atimeMs / 1000, original.mtimeMs / 1000);
  } catch (err) {
    logger.warn('Could not keep the modification time of a file moved by copying', { to, error: getErrorMessage(err) });
  }
  await removeSource(from, to, placed, refusalForCopy(from, to, source, placed));
  return 'copied';
}

/**
 * What the symbolic link at `from` has to say at `to` to lead to the same
 * place. A relative link is read from the folder it is in, so in another folder
 * it needs another text (#1126). An absolute one, or one that stays in its
 * folder, is kept as written. Refused when what it leads to is not in `within`,
 * the store the link is going to, where nothing could be read through it.
 */
async function linkTextFor(from: string, to: string, within: string | undefined): Promise<string> {
  const written = await fs.readlink(from);
  if (within !== undefined) {
    const [root, target] = await Promise.all([realpathDeepest(within), realpathDeepest(from)]);
    if (!isInside(root, target)) {
      logger.debug('Refusing to move a symbolic link into a store that does not hold its target', { from, to });
      throw new FileOpError(
        `${path.basename(from)} is a symbolic link, and the file it points to is not in the destination store, ` +
        `so the moved link could not be used there. Nothing was moved. Copy the file instead.`,
        'UNSUPPORTED'
      );
    }
  }
  if (path.isAbsolute(written)) return written;
  const [fromFolder, toFolder] = await Promise.all([fs.realpath(path.dirname(from)), fs.realpath(path.dirname(to))]);
  if (fromFolder === toFolder) return written;
  // Joined as text and resolved by the disk: a `..` after a linked folder goes
  // up from where that folder really is, which `path.resolve` does not know.
  const targetFolder = await fs.realpath(`${fromFolder}${path.sep}${path.dirname(written)}`)
    .catch(() => path.resolve(fromFolder, path.dirname(written)));
  const rewritten = path.relative(toFolder, path.join(targetFolder, path.basename(written))) || '.';
  if (rewritten !== written) logger.debug('Rewrote a relative symbolic link for its new folder', { from, to, written, rewritten });
  return rewritten;
}

/** Make a symbolic link again at `to`, leading where it did ({@link linkTextFor}), and remove the one at `from`. */
async function moveSymlink(from: string, to: string, source: BigIntStats, within?: string): Promise<DiskMoveOutcome> {
  const text = await linkTextFor(from, to, within);
  try {
    await fs.symlink(text, to);
  } catch (err) {
    if (errorCode(err) === 'EEXIST') return 'destination-taken';
    throw err;
  }
  const placed = await fs.lstat(to, { bigint: true });
  await removeSource(from, to, placed, refusalForCopy(from, to, source, placed));
  return 'renamed';
}

async function moveWithoutReplacing(from: string, to: string, within?: string): Promise<DiskMoveOutcome> {
  if (await isSameEntryInAnotherCase(from, to)) {
    await fs.rename(from, to);
    return 'renamed';
  }

  const source = await fs.lstat(from, { bigint: true });
  if (source.isSymbolicLink()) {
    const destFolder = await fs.stat(path.dirname(to), { bigint: true });
    return destFolder.dev === source.dev ? moveSymlink(from, to, source, within) : moveByCopy(from, to, source);
  }

  try {
    await fs.link(from, to);
  } catch (err) {
    const code = errorCode(err);
    if (code === 'EEXIST') return 'destination-taken';
    if (code === 'ENOENT') throw err;
    // EXDEV, EPERM, ENOTSUP, EOPNOTSUPP, ENOSYS, EMLINK, and on Windows EISDIR:
    // file systems do not agree on how to say "no hard link here". The copy
    // refuses a held destination as well, and fails with its own reason when
    // the trouble was something else.
    logger.debug('No hard link for this move; copying instead', { from, to, code });
    return moveByCopy(from, to, source);
  }
  // Both names are one file now, so a write in place reaches both, and two
  // different files mean that one name was saved over: the new one when the
  // file first seen at `from` is still there, and `from` otherwise. What is taken back is the
  // file first seen at `from`: were `to` replaced instead, that file stays.
  const linked = await fs.lstat(to, { bigint: true });
  await removeSource(from, to, source, async (now) => {
    if (sameInode(now, linked)) return null;
    return sameInode(now, source) ? destinationReplaced(from) : sourceChanged(from);
  });
  return 'renamed';
}

/**
 * Move a file on disk from one absolute path to another, never replacing what
 * is at the destination, even a file that arrives while the move is under
 * way. The destination's folder must exist. A checksum mismatch in the
 * copying fallback is a `FileOpError` `VERIFY_FAILED`. A source that was saved
 * again during the move, or a new name another file took over, is a
 * `CONFLICT`. The source stays in every case.
 * A system error is thrown as it is.
 *
 * A symbolic link at `from` is itself what moves, so a caller passes the path
 * of the link and not of the file it leads to. `within` is the folder of the
 * store the file is going to: a link whose target is outside it is refused
 * (`UNSUPPORTED`).
 */
export async function moveFileOnDisk(from: string, to: string, opts: { within?: string } = {}): Promise<DiskMoveOutcome> {
  const outcome = await moveWithoutReplacing(from, to, opts.within);
  if (outcome === 'destination-taken') {
    logger.debug('Something is at the destination of a move on disk; nothing was moved', { from, to });
  } else {
    logger.debug('Moved a file on disk', { from, to, outcome });
  }
  return outcome;
}
