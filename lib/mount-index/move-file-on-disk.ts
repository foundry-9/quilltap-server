/**
 * Moving a file, or a folder, on disk without ever replacing another.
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
 * A folder is moved whole by {@link moveFolderOnDisk}. The relative symbolic
 * links in it, and the folder itself when it is one, are rewritten to lead to
 * the same places from their new one (#1134, #1137).
 *
 * @module mount-index/move-file-on-disk
 */

import path from 'path';
import { randomUUID } from 'crypto';
import { constants as fsConstants, promises as fs } from 'fs';
import type { BigIntStats } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { walkTree } from '@/lib/files/walk';
import { followLinkText, isInside, locateEntry, realpathDeepest } from '@/lib/paths/resolve-inside';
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
export async function isSameEntryInAnotherCase(from: string, to: string): Promise<boolean> {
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

/**
 * Remove the name a hard link was just given (`placed`), when the link cannot
 * stand. Never the last name of a file: when the other one has gone or was saved
 * over meanwhile, this one holds the only copy of the bytes. Answers false when
 * the file is still there under the name.
 */
export async function removeSecondName(name: string, placed: BigIntStats): Promise<boolean> {
  try {
    const now = await fs.lstat(name, { bigint: true });
    if (!sameInode(now, placed)) {
      logger.warn('Another file replaced a hard link that was to be taken back; leaving it', { name });
      return true;
    }
    if (now.nlink < BigInt(2)) {
      logger.warn('A hard link that was to be taken back is the only name of its file by now; leaving it', { name });
      return false;
    }
    await fs.unlink(name);
    return true;
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return true;
    logger.error('Could not take back the new name of a hard link', { name, error: getErrorMessage(err) });
    return false;
  }
}

/** A file that is not what was read of it, or not there any more: {@link sourceChanged}, {@link sourceGone}. */
export class SourceChangedError extends FileOpError {}

/** The refusal of a move whose source is not what was read any more. `from` is any path of the file. */
export const sourceChanged = (from: string) => new SourceChangedError(
  `${path.basename(from)} was changed while it was being moved. The newer file was left where it is, and nothing was moved.`,
  'CONFLICT'
);

/** The refusal of a move whose source somebody else deleted, renamed or moved first. */
export const sourceGone = (from: string) => new SourceChangedError(
  `${path.basename(from)} was deleted or moved by something else while it was being moved. Nothing was moved.`,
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

/** What was at a path when its bytes were read, for {@link unlinkIfAsSeen}. */
export interface SeenOnDisk {
  /** The directory entry itself: a symbolic link's own. */
  entry: BigIntStats;
  /** The file the bytes come from: another one than the entry when that is a symbolic link. */
  file: BigIntStats;
}

/** Look at a path before its bytes are read. */
export async function seeOnDisk(absolutePath: string): Promise<SeenOnDisk> {
  const entry = await fs.lstat(absolutePath, { bigint: true });
  return { entry, file: entry.isSymbolicLink() ? await fs.stat(absolutePath, { bigint: true }) : entry };
}

/** Whether a path still leads to the same file by the same entry, and neither has been written to. */
export const isAsSeen = (now: SeenOnDisk, seen: SeenOnDisk): boolean =>
  sameUnchanged(now.entry, seen.entry) && sameUnchanged(now.file, seen.file);

/** Unlink a name, unless `refusal`, asked immediately before, answers with the reason it must stay. */
async function unlinkUnlessRefused(absolutePath: string, refusal: () => Promise<FileOpError | null>): Promise<void> {
  const refused = await refusal();
  if (refused) throw refused;
  await fs.unlink(absolutePath);
}

/** `changed`: another file, or another content, is there by now, and it stays. `gone`: nothing is. */
export type SeenRemoval = 'removed' | 'changed' | 'gone';

/**
 * Remove a file only while it is still the one that was looked at (`seen`, from
 * {@link seeOnDisk}), and answer what happened: the caller knows what a changed
 * or a missing file means for it. A save that changes neither the size nor the
 * modification time is not seen, and the check and the removal are two calls,
 * as in every move here.
 */
export async function unlinkIfAsSeen(absolutePath: string, seen: SeenOnDisk): Promise<SeenRemoval> {
  try {
    if (!isAsSeen(await seeOnDisk(absolutePath), seen)) {
      logger.debug('A file changed after it was read; it was not removed', { absolutePath });
      return 'changed';
    }
    await fs.unlink(absolutePath);
    return 'removed';
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') throw err;
    logger.debug('A file to be removed after it was read has gone already', { absolutePath });
    return 'gone';
  }
}

/**
 * {@link unlinkIfAsSeen} for a move, whose bytes were copied somewhere else. A
 * file saved there since is kept and the call is a `CONFLICT`; so is one that
 * has gone, because what took it has the file.
 */
export async function unlinkUnchanged(absolutePath: string, seen: SeenOnDisk): Promise<void> {
  const outcome = await unlinkIfAsSeen(absolutePath, seen);
  if (outcome === 'changed') throw sourceChanged(absolutePath);
  if (outcome === 'gone') throw sourceGone(absolutePath);
}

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
    await unlinkUnlessRefused(from, async () => refusal(await fs.lstat(from, { bigint: true })));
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
 * The entry a link's text names when read from `folder` (a real path). Followed
 * name by name: a `..` after a linked folder goes up from where that folder
 * really is, which `path.resolve` does not know. The last name is not followed,
 * so a link to another link still leads to that link.
 */
async function entryNamedBy(folder: string, text: string): Promise<string> {
  return path.join(await followLinkText(folder, path.dirname(text)), path.basename(text));
}

/** A relative link's text for `target`, read from `folder`. */
const relativeLinkText = (folder: string, target: string): string => path.relative(folder, target) || '.';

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
  const rewritten = relativeLinkText(toFolder, await entryNamedBy(fromFolder, written));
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

/** A symbolic link inside a folder about to move, and the text it needs afterwards. */
interface LinkRewrite {
  /** Where the link is, from the folder that moves. */
  relativePath: string;
  written: string;
  rewritten: string;
}

/** Real paths of a folder that moves: where it is, and where it is going. */
interface FolderMove {
  from: string;
  to: string;
}

/**
 * The text a link inside a moving folder needs at its new place, or `written`
 * when that still leads to the same place there. `folder` is the real path of
 * the folder the link is in, before the move.
 *
 * A link breaks in two ways: it climbs out of the moved folder with `..`, and
 * the folder gets another parent; or it comes into the folder from outside, by
 * the folder's old name. Another link on the way, inside the moved folder,
 * changes nothing: it is kept leading where it did as well.
 */
async function linkTextAfterFolderMove(move: FolderMove, folder: string, written: string): Promise<string> {
  const isMoving = (place: string) => isInside(move.from, place);
  const rebase = (place: string) => path.join(move.to, path.relative(move.from, place));
  const newParent = path.dirname(move.from) !== path.dirname(move.to);

  const named = await entryNamedBy(folder, written);
  const namesLink = await fs.lstat(named).then((st) => st.isSymbolicLink(), () => false);
  // The disk's own spelling, for the comparison with the moved folder's path.
  const target = namesLink ? named : await realpathDeepest(named);

  const absolute = path.isAbsolute(written);
  const root = absolute ? path.parse(written).root : '';
  const names = path.dirname(written).slice(root.length).split(path.sep === '\\' ? /[\\/]/ : '/');
  let breaks = false;
  let current = absolute ? root : folder;
  const goTo = (next: string, name: string): void => {
    if (isMoving(next) ? !isMoving(current) : isMoving(current) && name === '..' && newParent) breaks = true;
    current = next;
  };
  for (const name of names) goTo(await followLinkText(current, name), name);
  goTo(target, path.basename(written));
  if (!breaks) return written;

  const newTarget = isMoving(target) ? rebase(target) : target;
  return absolute ? newTarget : relativeLinkText(rebase(folder), newTarget);
}

/**
 * The links inside a folder that would lead elsewhere once it has moved. Linked
 * folders are not entered. A link that cannot be worked out (it leads round in
 * a circle) or a folder that cannot be read is left as it is: neither stops the
 * move.
 */
async function planLinkRewrites(move: FolderMove): Promise<LinkRewrite[]> {
  const rewrites: LinkRewrite[] = [];
  await walkTree(
    move.from,
    async ({ relativePath, absolutePath, dirent }) => {
      if (!dirent.isSymbolicLink()) return true;
      try {
        const written = await fs.readlink(absolutePath);
        const rewritten = await linkTextAfterFolderMove(move, path.dirname(absolutePath), written);
        if (rewritten !== written) rewrites.push({ relativePath, written, rewritten });
      } catch (err) {
        logger.warn('Could not follow a symbolic link in a folder being moved; it is moved as it is written', {
          link: absolutePath, error: getErrorMessage(err),
        });
      }
      return false;
    },
    {
      onReadError: (relativeDir, err) => logger.warn('Could not read a folder being moved; symbolic links in it are not checked', {
        folder: path.join(move.from, relativeDir), error: getErrorMessage(err),
      }),
    },
  );
  return rewrites;
}

/**
 * Give a link its new text: a new link beside it takes its name in one step, so
 * a failure leaves the old one. Best-effort. The folder has moved by now with
 * everything in it, and one link that could not be rewritten is no reason to
 * take that back; it is logged with its path.
 */
async function rewriteLink(link: string, { written, rewritten }: LinkRewrite): Promise<void> {
  const beside = `${link}.${randomUUID()}.tmp`;
  try {
    if (await fs.readlink(link) !== written) {
      logger.warn('A symbolic link in a moved folder was changed meanwhile; leaving it', { link });
      return;
    }
    await fs.symlink(rewritten, beside);
    await fs.rename(beside, link);
    logger.debug('Rewrote a symbolic link in a moved folder', { link, written, rewritten });
  } catch (err) {
    await fs.unlink(beside).catch(() => undefined);
    logger.warn('Could not rewrite a symbolic link in a moved folder; it no longer leads where it did', {
      link, written, rewritten, error: getErrorMessage(err),
    });
  }
}

/**
 * Whether anything is at a path. A symbolic link counts, even a broken one,
 * which `fs.access` calls a free path. A path below a file, or below a broken
 * link, can never hold a folder, and is a `FileOpError` `INVALID_PATH`.
 */
export async function isPathHeld(absolutePath: string): Promise<boolean> {
  if (await entryIsThere(absolutePath)) return true;
  let above = path.dirname(absolutePath);
  while (above !== path.dirname(above) && !(await entryIsThere(above))) above = path.dirname(above);
  if (await fs.stat(above).then((st) => st.isDirectory(), () => false)) return false;
  logger.debug('A destination is below something that is not a folder', { destination: absolutePath, above });
  throw new FileOpError(
    `The destination cannot be made: ${path.basename(above)}, which is part of its path, is not a folder.`,
    'INVALID_PATH'
  );
}

/**
 * Whether a directory entry is at a path, a broken symbolic link included. An
 * `lstat` that finds nothing says `ENOENT`, or `ENOTDIR` below a file; any
 * other error is thrown. For whether a new file can go there, ask
 * {@link isPathHeld}.
 */
export async function entryIsThere(absolutePath: string): Promise<boolean> {
  try {
    await fs.lstat(absolutePath);
    return true;
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '')) return false;
    throw err;
  }
}

/**
 * Move a folder on disk, whole, making the destination's parent folders. The
 * answer is `destination-taken`, and nothing has changed, when anything is at
 * the destination, a broken symbolic link included (#1138). A folder that
 * arrives there after that check is replaced only if it is empty. A folder
 * into itself, or to a path below a file, is a `FileOpError` `INVALID_PATH`; a
 * system error is thrown as it is.
 *
 * `from` may be a symbolic link to a folder: the link moves, and leads where it
 * did ({@link moveFileOnDisk}). A symbolic link inside the folder that would
 * lead elsewhere from its new place is rewritten; one that still works keeps
 * its text. Links elsewhere that lead into the folder are not followed up.
 */
export async function moveFolderOnDisk(from: string, to: string): Promise<DiskMoveOutcome> {
  if (await isSameEntryInAnotherCase(from, to)) {
    await fs.rename(from, to);
    logger.debug('Respelled a folder on disk', { from, to });
    return 'renamed';
  }
  if (await isPathHeld(to)) {
    logger.debug('Something is at the destination of a folder move on disk; nothing was moved', { from, to });
    return 'destination-taken';
  }

  const isLink = (await fs.lstat(from)).isSymbolicLink();
  const move: FolderMove = {
    from: await fs.realpath(from),
    to: (await locateEntry(path.dirname(to), to)).entryPath,
  };
  if (isInside(from, to) || (!isLink && isInside(move.from, move.to))) {
    throw new FileOpError(`A folder cannot be put inside itself: ${path.basename(from)}`, 'INVALID_PATH');
  }

  if (isLink) {
    await fs.mkdir(path.dirname(to), { recursive: true });
    return moveFileOnDisk(from, to);
  }
  const rewrites = await planLinkRewrites(move);
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.rename(from, to);
  for (const rewrite of rewrites) await rewriteLink(path.join(to, rewrite.relativePath), rewrite);
  logger.debug('Moved a folder on disk', { from, to, linksRewritten: rewrites.length });
  return 'renamed';
}
