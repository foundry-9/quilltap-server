/**
 * Which paths of a store's index lie in a folder.
 *
 * The index has one rule for both kinds of store: ASCII letter case does not
 * tell two paths apart, and nothing else is folded (`foldStorePath`). For a
 * database store that is the whole answer: `Café` and `CAFÉ` are two folders. A
 * folder store's paths are names on a disk too, and one disk calls `Lore` and
 * `lore` one directory where another holds both. So there the disk is asked
 * about each other spelling of the folder, once. A delete, a copy or a move
 * that goes by a wider rule takes the files of both (S8.P1).
 *
 * @module mount-index/folder-members
 */

import { promises as fs, type BigIntStats } from 'fs';
import path from 'path';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { foldDiskPath } from './same-disk-file';
import { sameStorePath } from './store-path-fold';

const logger = createServiceLogger('MountIndex:FolderMembers');

type Store = Pick<DocMountPoint, 'id' | 'mountType' | 'basePath'>;

const depthOf = (folder: string): number => (folder === '' ? 0 : folder.split('/').length);

/** How a path spells a folder it may lie in: as many of its first names as the folder has. Null when it has no more names than that. */
function spellingIn(child: string, folder: string): string | null {
  const names = child.split('/');
  const depth = depthOf(folder);
  return names.length > depth ? names.slice(0, depth).join('/') : null;
}

/**
 * What is left of a path after the folder it lies in. By names and not by
 * length: another spelling of the folder can have another length.
 */
export const pathWithin = (child: string, folder: string): string => child.split('/').slice(depthOf(folder)).join('/');

/** `absent` when the disk says that nothing is there. Any other failure to look is thrown: it is not an answer. */
function orWhenAbsent<T>(look: Promise<T>, absent: T): Promise<T> {
  return look.catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return absent;
    throw err;
  });
}

/** What is at a path of the store on disk, a link not followed. Null only when nothing is: a disk that cannot say throws. */
const entryAt = (store: Store, relativePath: string): Promise<BigIntStats | null> =>
  orWhenAbsent<BigIntStats | null>(fs.lstat(path.join(store.basePath, relativePath), { bigint: true }), null);

/**
 * Whether a folder of the store is a directory on disk. A link to one is not.
 *
 * @throws when the disk cannot be asked
 */
export const isDirectoryAt = async (store: Store, folder: string): Promise<boolean> =>
  (await entryAt(store, folder))?.isDirectory() ?? false;

/**
 * Answers which directories on disk the index has the one row of a folder for,
 * each as the disk spells it: `Lore/Empty` and `lore/Empty`, or only the second
 * when `Lore` has no such subfolder. Links are not followed. What a directory
 * holds is read once and kept, so make a new one for each request, and after a
 * change on disk.
 *
 * @throws (the answer) when the disk cannot be asked
 */
export function directoriesOfRow(store: Store): (folder: string) => Promise<string[]> {
  const listings = new Map<string, Promise<string[]>>();
  const subfoldersOf = (folder: string): Promise<string[]> => {
    let listing = listings.get(folder);
    if (!listing) {
      listing = orWhenAbsent(fs.readdir(path.join(store.basePath, folder), { withFileTypes: true }), [])
        .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
      listings.set(folder, listing);
    }
    return listing;
  };
  return async (folder) => {
    let found = [''];
    for (const name of folder.split('/')) {
      const below: string[] = [];
      for (const above of found) {
        for (const subfolder of await subfoldersOf(above)) {
          if (sameStorePath(subfolder, name)) below.push(path.posix.join(above, subfolder));
        }
      }
      found = below;
    }
    logger.debug('Asked the disk which directories a folder row stands for', { mountPointId: store.id, folder, found });
    return found;
  };
}

const isOneEntry = (a: BigIntStats, b: BigIntStats): boolean => a.dev === b.dev && a.ino === b.ino;

/**
 * Whether `spelling` names the folder `folder`. In a folder store two spellings
 * that a disk may fold are one folder when the disk has one directory under
 * both. Where it has none under `spelling` the index's rule decides, and a
 * directory only `spelling` leads to is another folder than the one asked for.
 *
 * @throws when the disk cannot be asked
 */
export async function isSpellingOf(store: Store, spelling: string, folder: string): Promise<boolean> {
  if (spelling === folder) return true;
  if (store.mountType === 'database' || !store.basePath) return sameStorePath(spelling, folder);
  if (foldDiskPath(spelling) !== foldDiskPath(folder)) return false;
  const [found, own] = await Promise.all([entryAt(store, spelling), entryAt(store, folder)]);
  const same = found ? own !== null && isOneEntry(found, own) : sameStorePath(spelling, folder);
  logger.debug('Asked the disk whether two spellings are one folder', { mountPointId: store.id, spelling, folder, same });
  return same;
}

/**
 * Answers whether a path of the index lies in this folder, at any depth. `''` is
 * the store's own folder. Ask before the folder is changed on disk; the answers
 * about a spelling are kept, so make a new one for each request.
 */
export function membersOf(store: Store, folder: string): (child: string) => Promise<boolean> {
  const answers = new Map<string, Promise<boolean>>();
  return async (child) => {
    if (folder === '') return child !== '';
    const spelling = spellingIn(child, folder);
    if (spelling === null) return false;
    let answer = answers.get(spelling);
    if (!answer) {
      answer = isSpellingOf(store, spelling, folder);
      answers.set(spelling, answer);
    }
    return answer;
  };
}

/**
 * The spellings of a folder that these paths have and the index does not take
 * for the folder's own, where the disk says they are the folder: `Café` when it
 * is `CAFÉ` on a disk that ignores case. Entries made before the folder was
 * re-cased outside Quilltap have them, and once the folder has moved the disk
 * can no longer tell.
 */
export async function otherSpellingsOf(store: Store, folder: string, paths: Iterable<string>): Promise<string[]> {
  if (store.mountType === 'database') return [];
  const isIn = membersOf(store, folder);
  const found = new Set<string>();
  for (const child of paths) {
    const spelling = spellingIn(child, folder);
    if (spelling !== null && !found.has(spelling) && !sameStorePath(spelling, folder) && await isIn(child)) found.add(spelling);
  }
  return [...found];
}

/**
 * Answers whether a path was, or lay in, a folder that has just moved from
 * `from` to `to`. The disk no longer has it at `from`, so the index's rule is
 * all there is, less one case: a directory that still stands under another
 * spelling, and is not the destination, is another folder. A disk that cannot
 * be asked leaves the path where it is, and the next scan settles it.
 */
export function membersOfMoved(store: Store, from: string, to: string): (child: string) => Promise<boolean> {
  const answers = new Map<string, Promise<boolean>>();
  const wentAlong = async (spelling: string): Promise<boolean> => {
    if (spelling === from) return true;
    if (!sameStorePath(spelling, from)) return false;
    try {
      const standing = await entryAt(store, spelling);
      const destination = standing && await entryAt(store, to);
      const same = !standing || (destination !== null && isOneEntry(standing, destination));
      logger.debug('Asked whether an entry went along with a moved folder', { mountPointId: store.id, spelling, from, to, same });
      return same;
    } catch (err) {
      logger.warn('Could not ask the disk about a folder spelled like one that moved; its entries stay', {
        mountPointId: store.id, spelling, from, to, error: getErrorMessage(err),
      });
      return false;
    }
  };
  return async (child) => {
    const spelling = child.split('/').slice(0, depthOf(from)).join('/');
    let answer = answers.get(spelling);
    if (!answer) {
      answer = wentAlong(spelling);
      answers.set(spelling, answer);
    }
    return answer;
  };
}
