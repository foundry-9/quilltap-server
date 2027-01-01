/**
 * The files that cut-off saves left in a store's folder, for the person who decides
 * about them (the owner's ruling on refactor 5.1's S8.P12, 2027-01-01). What they are,
 * and how one is told from the file of a running save, is `write-leftovers.ts`.
 * Quilltap never removes one by itself: both changes here are a person's.
 *
 *  - {@link listLeftovers} does not walk the folder at every look. Each scan remembers
 *    what it passed (`rememberLeftovers`), and only a store that no scan has walked
 *    lately, a frozen one for example, is walked here, once for everybody who asks. A
 *    remembered file is looked at again each time. Like a scan, neither goes into folders
 *    that the store's exclude patterns leave out.
 *  - {@link removeLeftover} deletes one for good.
 *  - {@link keepLeftover} makes a visible file of one: under its document's own name
 *    when nothing is there, else beside the document. It writes over nothing. There is
 *    deliberately no "put the old text back": a safety copy that was itself cut off holds
 *    less than its document, and nothing in it says so. Side by side, a person can see.
 *
 * Both changes ask the writers' guard, take only a path that has the name of such a
 * file, and go by the file as it was listed.
 *
 * @module mount-index/store-leftovers
 */

import path from 'path';
import { promises as fs } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { createSingleFlight } from '@/lib/utils/single-flight';
import { assertStoreMayBeRead } from './capabilities';
import { FileOpError } from './file-op-error';
import { copyFile } from './file-ops';
import { entryIsThere, seeOnDisk, unlinkIfAsSeen, type SeenOnDisk } from './move-file-on-disk';
import { normaliseRelativePath } from './path-utils';
import { publishMountChange } from './realtime';
import { assertStoreFolderReachable, resolveFsAbsolute, resolveFsEntry } from './resolve-fs-absolute';
import { walkDirectory } from './scanner';
import { guardStoreWriteById } from './store-write-guard';
import type { LeftoverAsListed, LeftoverKept, LeftoverKind, LeftoverRemoved, StoreLeftover, StoreLeftovers } from './store-leftovers.types';
import {
  documentOfLeftover, isLeftBehind, isSafetyCopy, isWriteLeftover, leftoversTurn, rememberedLeftovers, rememberLeftovers, type FoundLeftovers,
} from './write-leftovers';

const logger = createServiceLogger('MountIndex:StoreLeftovers');

/** The most that one answer describes. */
const MOST_SHOWN = 200;
/** How many names are tried for a file that is kept beside its document. */
const MOST_NAMES = 50;

const walking = createSingleFlight<FoundLeftovers>('mount-index.store-leftovers');
/** Two windows act on one file in turn, so that the second finds it gone. */
const oneAtATime = createKeyedLock('mount-index.store-leftovers');

const kindOf = (relativePath: string): LeftoverKind => (isSafetyCopy(relativePath) ? 'earlier-text' : 'unfinished-save');
const withSlashes = (relativePath: string): string => relativePath.split(path.sep).join('/');
const isGone = (err: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

async function walkForLeftovers(store: DocMountPoint): Promise<FoundLeftovers> {
  const turnBefore = leftoversTurn();
  const leftovers: string[] = [];
  const unread: string[] = [];
  await walkDirectory(resolveFsAbsolute(store, ''), store.includePatterns, store.excludePatterns, '', unread, leftovers);
  // "Could not look" is not "there are none".
  if (unread.includes('')) throw new FileOpError("The store's folder could not be read, so nobody can say whether a save left a file in it.", 'CONFLICT');
  const walk = { paths: leftovers, unreadFolders: unread.length, at: Date.now() };
  rememberLeftovers(store, walk, turnBefore);
  logger.debug('Walked the folder of a store for files that saves left', { mountPointId: store.id, found: leftovers.length, unreadFolders: unread.length });
  return walk;
}

/** One of them as it is now; null when it has gone, or belongs to a save that is running. */
async function describe(root: string, relativePath: string): Promise<StoreLeftover | null> {
  const stat = await fs.lstat(path.join(root, relativePath), { bigint: true }).catch((err: unknown) => {
    if (isGone(err)) return null;
    throw err;
  });
  if (!stat?.isFile() || !isLeftBehind(relativePath, Number(stat.mtimeMs))) return null;
  const document = documentOfLeftover(relativePath);
  return {
    path: withSlashes(relativePath),
    kind: kindOf(relativePath),
    sizeBytes: Number(stat.size),
    mtimeMs: Number(stat.mtimeMs),
    documentPath: document === null ? null : withSlashes(document),
    documentExists: document === null ? null : await entryIsThere(path.join(root, document)).catch(() => null),
  };
}

/**
 * The files that cut-off saves left in a store's folder. A frozen store is looked at
 * like any other. None for a database-backed store, whose saves leave no files.
 *
 * @throws FileOpError `MOUNT_NOT_FOUND`; `CONFLICT` when the store is out of sight or its
 *   folder cannot be read
 */
export async function listLeftovers(mountPointId: string): Promise<StoreLeftovers> {
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (!store) throw new FileOpError(`Mount point not found: ${mountPointId}`, 'MOUNT_NOT_FOUND');
  if (store.mountType === 'database') return { leftovers: [], notShown: 0, notRead: 0, lookedAt: null };
  assertStoreMayBeRead(store);
  await assertStoreFolderReachable(store, '', 'Not looking for files that saves left: the folder of the store cannot be reached');

  const remembered = rememberedLeftovers(store);
  const walk = remembered ?? await walking.run(store.id, () => walkForLeftovers(store));
  const root = resolveFsAbsolute(store, '');
  const paths = [...walk.paths].sort();
  const leftovers: StoreLeftover[] = [];
  let notRead = walk.unreadFolders;
  for (const relativePath of paths.slice(0, MOST_SHOWN)) {
    try {
      const one = await describe(root, relativePath);
      if (one) leftovers.push(one);
    } catch (err) {
      notRead++;
      logger.warn('A file that a save left could not be looked at', { mountPointId, relativePath, error: getErrorMessage(err) });
    }
  }
  const notShown = Math.max(0, paths.length - MOST_SHOWN);
  logger.debug('Listed the files that saves left in a store', {
    mountPointId, walked: remembered === null, leftovers: leftovers.length, known: paths.length, notShown, notRead,
  });
  return { leftovers, notShown, notRead, lookedAt: new Date(walk.at).toISOString() };
}

/** The path, when it has the name of such a file; nothing else is ever changed from here. */
function leftoverPath(given: string): string {
  const relativePath = normaliseRelativePath(given);
  if (!isWriteLeftover(relativePath)) {
    throw new FileOpError(`${relativePath} is not a file that a save left behind.`, 'INVALID_PATH');
  }
  return relativePath;
}

/**
 * Find the file that was listed, as it was listed.
 *
 * @throws FileOpError `SOURCE_NOT_FOUND` when it has gone; `CONFLICT` when it is another
 *   one by now or a running save has it, or when the store's folder is away; `INVALID_PATH`
 *   for a path that leaves the store
 */
async function findListed(store: DocMountPoint | null, mountPointId: string, relativePath: string, listed: LeftoverAsListed): Promise<{ absolutePath: string; seen: SeenOnDisk }> {
  if (!store) throw new FileOpError(`Mount point not found: ${mountPointId}`, 'MOUNT_NOT_FOUND');
  if (store.mountType === 'database') throw new FileOpError('A database-backed store has no files that a save left behind.', 'UNSUPPORTED');
  const name = path.basename(relativePath);
  const absolutePath = await resolveFsEntry(store, relativePath);
  await assertStoreFolderReachable(store, relativePath);
  const seen = await seeOnDisk(absolutePath).catch((err: unknown) => {
    if (!isGone(err)) throw err;
    throw new FileOpError(`${name} is not there any more. Nothing was changed.`, 'SOURCE_NOT_FOUND');
  });
  const { entry } = seen;
  if (!entry.isFile()) throw new FileOpError(`${name} is not a file that a save left behind.`, 'INVALID_PATH');
  const mtimeMs = Number(entry.mtimeMs);
  const inUse = !isLeftBehind(relativePath, mtimeMs);
  if (inUse || Number(entry.size) !== listed.sizeBytes || mtimeMs !== listed.mtimeMs) {
    logger.debug('A file that a save left is not as it was listed', { mountPointId, relativePath, inUse, listed, sizeBytes: Number(entry.size), mtimeMs });
    throw new FileOpError(inUse
      ? `${name} may belong to a save that is still running. Nothing was changed.`
      : `${name} has changed since it was listed. Nothing was changed.`, 'CONFLICT');
  }
  return { absolutePath, seen };
}

/**
 * Delete one of them for good.
 *
 * @throws FileOpError as the writers' guard and {@link findListed} do; nothing has been deleted then
 */
export async function removeLeftover(mountPointId: string, listed: LeftoverAsListed): Promise<LeftoverRemoved> {
  const relativePath = leftoverPath(listed.path);
  return oneAtATime(`${mountPointId}:${relativePath}`, async () => {
    const store = await guardStoreWriteById(mountPointId, 'delete', { door: 'store-leftovers.removeLeftover', relativePath });
    const { absolutePath, seen } = await findListed(store, mountPointId, relativePath, listed);
    const outcome = await unlinkIfAsSeen(absolutePath, seen);
    if (outcome !== 'removed') {
      const name = path.basename(relativePath);
      throw outcome === 'gone'
        ? new FileOpError(`${name} is not there any more. Nothing was changed.`, 'SOURCE_NOT_FOUND')
        : new FileOpError(`${name} has changed since it was listed. Nothing was changed.`, 'CONFLICT');
    }
    logger.info('Removed a file that a save had left', { mountPointId, relativePath, kind: kindOf(relativePath), sizeBytes: listed.sizeBytes });
    publishMountChange(mountPointId);
    return { mountPointId, path: relativePath };
  });
}

/** The names a kept file may have, in turn: its document's own when that is free, then ones that say what it is. */
function* namesToKeep(document: string, documentExists: boolean, kind: LeftoverKind): Generator<string> {
  if (!documentExists) yield document;
  const { dir, name, ext } = path.posix.parse(document);
  const what = kind === 'earlier-text' ? 'earlier text' : 'unfinished save';
  for (let n = 1; n <= MOST_NAMES; n++) yield path.posix.join(dir, `${name} (${what}${n === 1 ? '' : ` ${n}`})${ext}`);
}

/**
 * Make a visible file of one of them, and let the hidden one go. The copy is the file
 * doors' own (`copyFile`): it replaces nothing, is read back, is closed to characters
 * where its text asks for that, and is indexed. The hidden file goes only after it.
 *
 * @throws FileOpError as the writers' guard, {@link findListed} and `copyFile` do;
 *   `UNSUPPORTED` when its name does not say which document it belongs to. The file is then still there
 */
export async function keepLeftover(mountPointId: string, listed: LeftoverAsListed): Promise<LeftoverKept> {
  const relativePath = leftoverPath(listed.path);
  return oneAtATime(`${mountPointId}:${relativePath}`, async () => {
    const store = await guardStoreWriteById(mountPointId, 'write', { door: 'store-leftovers.keepLeftover', relativePath });
    const { absolutePath, seen } = await findListed(store, mountPointId, relativePath, listed);
    const document = documentOfLeftover(relativePath);
    if (document === null) {
      throw new FileOpError(
        `${path.basename(relativePath)} does not say which document it belongs to, because that name was too long. Rename it by hand, in the store's folder.`, 'UNSUPPORTED');
    }
    const documentExists = await entryIsThere(path.join(path.dirname(absolutePath), path.basename(document)));
    const keptAs = await copyToFreeName(mountPointId, relativePath, namesToKeep(withSlashes(document), documentExists, kindOf(relativePath)));
    const leftoverRemoved = await unlinkIfAsSeen(absolutePath, seen).then((outcome) => outcome !== 'changed', (err: unknown) => {
      logger.warn('A file that a save left was kept under a name of its own, and could not be removed', { mountPointId, relativePath, keptAs, error: getErrorMessage(err) });
      return false;
    });
    logger.info('Kept a file that a save had left', { mountPointId, relativePath, keptAs, leftoverRemoved });
    publishMountChange(mountPointId);
    return { mountPointId, path: relativePath, keptAs, leftoverRemoved };
  });
}

async function copyToFreeName(mountPointId: string, sourcePath: string, names: Iterable<string>): Promise<string> {
  for (const destPath of names) {
    try {
      return (await copyFile({ sourceMountPointId: mountPointId, sourcePath, destMountPointId: mountPointId, destPath })).destPath;
    } catch (err) {
      if (!(err instanceof FileOpError) || err.code !== 'DEST_EXISTS') throw err;
      logger.debug('A name for a file that a save left is taken; trying the next', { mountPointId, sourcePath, destPath });
    }
  }
  throw new FileOpError(`Every name that ${path.basename(sourcePath)} could be kept under is taken. Nothing was changed.`, 'DEST_EXISTS');
}
