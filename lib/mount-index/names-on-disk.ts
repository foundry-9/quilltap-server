/**
 * Whether a file on disk has a Markdown name anywhere in the folder-backed
 * stores, and what all its names there are, asked of the disk and not of the index.
 *
 * `notes.txt` is closed to characters when it is a hard link of a closed
 * `notes.md`. The index cannot say so where the store's patterns leave
 * `notes.md` out of it, so the folders themselves are walked, whatever the
 * patterns say. The disk has no way to list a file's names, so one walk notes
 * every file with more than one name, and the answer is kept.
 *
 * What a kept walk may answer for:
 *
 *  - Making, renaming or removing any name of a file changes its `ctime`. A file
 *    that has changed since the walk is walked for again.
 *  - Moving or renaming a folder does not change the `ctime` of the files in it,
 *    but brings whatever names it holds into a store. So "no Markdown name"
 *    stands by itself only when every name the disk counts was found (a folder
 *    that moves keeps its files' names). Otherwise the walked folders are looked
 *    at first ({@link stillHolds}): a folder that is new, or gone, means another walk.
 *    One such look is good for a second, so a listing does not repeat it per file.
 *
 * The rest is by rule:
 *
 *  - A file with one name is never walked for, and a caller asks only about text
 *    that closes something, so most stores are never walked.
 *  - Once as many names are found as the disk says the file has, no other store is
 *    walked. A name is counted once, however many stores have it in their folder. A
 *    file whose other names are all outside the stores (a backup tool's copy) has no
 *    Markdown name here, and stays as open as its own name leaves it.
 *  - A store that is out of sight is walked only for a change that Quilltap is about to
 *    make (`folderStoresWithNamesToChange`), after every other store and only while names are
 *    missing. A read, a scan and a start never walk it. Nothing but the size of the folder
 *    limits the walk: it goes through all of its subfolders, and not through links.
 *  - A folder or a Markdown file that cannot be looked at may be the name, so the
 *    answer is then `unknown`, for a minute, after which the walk is made again.
 *    Whoever is asked for the file now closes it; nobody records it as closed.
 *
 * @module mount-index/names-on-disk
 */

import path from 'path';
import { promises as fs } from 'fs';
import type { BigIntStats } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { walkTree } from '@/lib/files/walk';
import { createCache } from '@/lib/utils/cache';
import { createSingleFlight } from '@/lib/utils/single-flight';
import { detectNativeText } from './path-utils';

const logger = createServiceLogger('MountIndex:NamesOnDisk');

/** Whether a file has a Markdown name in a store; `unknown` when a place that may hold one could not be looked at. */
export type MarkdownNameAnswer = 'yes' | 'no' | 'unknown';

/** What a walk saw of one file with more than one name. */
interface SeenFile {
  /** Null when its names disagreed: one was made while the walk was going on. */
  ctimeNs: bigint | null;
  /** Each by the folder it is in, as the disk knows that folder, so that two stores over one folder count it once. */
  names: Set<string>;
  /** The same names, by their paths from the walked folder. */
  paths: Set<string>;
  markdown: boolean;
  /** Its `ctime` was read before the walk began, so no name can have been made behind the walk. */
  settled: boolean;
}

/** What a walk saw of one folder in it (or of the store's own folder). */
interface SeenFolder {
  key: string;
  ctimeNs: bigint;
  /** Its `ctime` was old enough when read that a change made since must show in it. */
  settled: boolean;
}

interface FolderWalk {
  startedAt: number;
  files: Map<string, SeenFile>;
  /** By the path from the store's folder, `''` for that folder itself. */
  folders: Map<string, SeenFolder>;
  /** Something that could be a Markdown name could not be looked at. */
  incomplete: boolean;
  /** What that was, by the path from the store's folder. */
  unread: string[];
  /**
   * Files that are not Markdown and could not be looked at. No Markdown name is
   * hidden by one, so the walk is not `incomplete` for it; whoever asks for every
   * name (`namesOnDisk`) has not seen them all.
   */
  unreadFiles: string[];
}

/** Files looked at together. */
const STAT_BATCH = 64;
/** How much older than a walk a `ctime` must be for the walk to have seen every name: disks keep coarse time. */
const CLOCK_SLACK_MS = 2_000;
const WALK_TTL_MS = 60 * 60_000;
const INCOMPLETE_WALK_TTL_MS = 60_000;
/** Looks at a file whose names or folders keep changing before the answer is `unknown`. */
const MAX_LOOKS = 3;

const walks = createCache<FolderWalk>('mount-index.names-on-disk', {
  maxEntries: 32,
  ttlMs: (walk) => (walk.incomplete ? INCOMPLETE_WALK_TTL_MS : WALK_TTL_MS),
});
/** When a walk's folders were last known to be the ones on disk. One look is good for a second from when it began. */
const checked = createCache<{ walk: FolderWalk; at: number }>('mount-index.names-on-disk.checked', {
  maxEntries: 32,
  ttlMs: ({ at }) => at + 1_000 - Date.now(),
});
const walking = createSingleFlight<FolderWalk>('mount-index.names-on-disk');
const checking = createSingleFlight<boolean>('mount-index.names-on-disk.folders');

const isMarkdown = (name: string): boolean => detectNativeText(name) === 'markdown';
const isGone = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
const keyOf = ({ dev, ino }: Pick<BigIntStats, 'dev' | 'ino'>): string => `${dev}:${ino}`;

const seenFolder = (stat: BigIntStats, readAt: number): SeenFolder => ({
  key: keyOf(stat), ctimeNs: stat.ctimeNs, settled: Number(stat.ctimeNs) / 1e6 < readAt - CLOCK_SLACK_MS,
});
/** Whether a folder is another one, or somewhere inside it. */
const isAtOrIn = (folder: string, inside: string): boolean => {
  const relative = path.relative(folder, inside);
  return relative === '' || !(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
};

/** Note every file in a folder that has more than one name, whatever the store's patterns say of it. */
async function walkFolder(folder: string): Promise<FolderWalk> {
  const startedAt = Date.now();
  const walk: FolderWalk = { startedAt, files: new Map(), folders: new Map(), incomplete: false, unread: [], unreadFiles: [] };
  const missed = (relativePath: string, error: unknown): void => {
    walk.incomplete = true;
    walk.unread.push(relativePath);
    logger.warn('A part of a store\'s folder could not be looked at for the names of a hard link', {
      folder, relativePath, error: getErrorMessage(error),
    });
  };
  const note = async (relativePath: string, absolutePath: string): Promise<void> => {
    try {
      const stat = await fs.lstat(absolutePath, { bigint: true });
      if (!stat.isFile() || Number(stat.nlink) < 2) return;
      const seen = walk.files.get(keyOf(stat));
      const parent = path.dirname(relativePath);
      const name = `${walk.folders.get(parent === '.' ? '' : parent)!.key}/${path.basename(relativePath)}`;
      walk.files.set(keyOf(stat), {
        ctimeNs: !seen || seen.ctimeNs === stat.ctimeNs ? stat.ctimeNs : null,
        names: new Set([...(seen?.names ?? []), name]),
        paths: new Set([...(seen?.paths ?? []), relativePath]),
        markdown: (seen?.markdown ?? false) || isMarkdown(relativePath),
        settled: false,
      });
    } catch (error) {
      if (isMarkdown(relativePath)) missed(relativePath, error);
      else if (!isGone(error)) {
        walk.unreadFiles.push(relativePath);
        logger.debug('A file of a store could not be looked at for the names of a hard link', { folder, relativePath, error: getErrorMessage(error) });
      }
    }
  };
  // Noted before it is read, so that what arrives in it meanwhile shows as a change.
  const noteFolder = async (relativePath: string, absolutePath: string): Promise<boolean> => {
    try {
      walk.folders.set(relativePath, seenFolder(await fs.lstat(absolutePath, { bigint: true }), Date.now()));
      return true;
    } catch (error) {
      // The store's own folder being gone means no name is in it. One that went
      // during the walk may have been moved to where the walk had already been.
      if (relativePath !== '' || !isGone(error)) missed(relativePath, error);
      return false;
    }
  };
  if (!(await noteFolder('', folder))) return walk;
  const batch: Array<Promise<void>> = [];
  let looked = 0;
  await walkTree(folder, async ({ relativePath, absolutePath, dirent }) => {
    if (dirent.isDirectory()) return noteFolder(relativePath, absolutePath);
    if (!dirent.isFile()) return false;
    looked += 1;
    batch.push(note(relativePath, absolutePath));
    if (batch.length >= STAT_BATCH) await Promise.all(batch.splice(0));
    return false;
  }, {
    onReadError: (relativeDir, error) => { if (relativeDir !== '' || !isGone(error)) missed(relativeDir, error); },
  });
  await Promise.all(batch);
  logger.debug('Walked a store\'s folder for files with more than one name', {
    folder, looked, multiplyNamed: walk.files.size, incomplete: walk.incomplete, ms: Date.now() - walk.startedAt,
  });
  return walk;
}

/** Whether a walk still answers for a file. */
function answersFor(walk: FolderWalk, file: BigIntStats): boolean {
  const seen = walk.files.get(keyOf(file));
  const before = Number(file.ctimeNs) / 1e6 < walk.startedAt - CLOCK_SLACK_MS;
  return seen ? seen.ctimeNs === file.ctimeNs && (seen.settled || before) : before;
}

/** The kept walk of a folder that answers for a file, or a new one. */
async function walkFor(folder: string, file: BigIntStats): Promise<FolderWalk> {
  for (;;) {
    const kept = walks.get(folder);
    if (kept && answersFor(kept, file)) return kept;
    const running = walking.peek(folder);
    if (running) {
      // It began before this file was asked about; it may answer all the same.
      await running;
      continue;
    }
    const walk = await walking.run(folder, async () => {
      const made = await walkFolder(folder);
      walks.set(folder, made);
      checked.set(folder, { walk: made, at: made.startedAt });
      return made;
    });
    const seen = walk.files.get(keyOf(file));
    if (!seen) walk.files.set(keyOf(file), { ctimeNs: file.ctimeNs, names: new Set(), paths: new Set(), markdown: false, settled: true });
    else if (seen.ctimeNs === file.ctimeNs) seen.settled = true;
    return walk;
  }
}

/**
 * Whether the folders a walk went through are still the ones in the store: none
 * has arrived, and none has left its place. Files that came or went do not
 * matter here, since that changes the `ctime` of the file asked about.
 */
async function stillHolds(folder: string, walk: FolderWalk): Promise<boolean> {
  const at = Date.now();
  if (checked.peek(folder)?.walk === walk) return true;
  return checking.run(folder, async () => {
    const known = new Set([...walk.folders.values()].map((seen) => seen.key));
    const holds = async ([relativePath, seen]: [string, SeenFolder]): Promise<boolean> => {
      const absolutePath = path.join(folder, relativePath);
      try {
        const now = seenFolder(await fs.lstat(absolutePath, { bigint: true }), at);
        if (now.key !== seen.key) return false;
        if (now.ctimeNs === seen.ctimeNs && seen.settled) return true;
        for (const child of await fs.readdir(absolutePath, { withFileTypes: true })) {
          if (!child.isDirectory()) continue;
          if (!known.has(keyOf(await fs.lstat(path.join(absolutePath, child.name), { bigint: true })))) return false;
        }
        walk.folders.set(relativePath, now);
        return true;
      } catch (error) {
        logger.debug('A folder a walk went through cannot be looked at any more', { folder, relativePath, error: getErrorMessage(error) });
        return false;
      }
    };
    const folders = [...walk.folders];
    for (let i = 0; i < folders.length; i += STAT_BATCH) {
      if ((await Promise.all(folders.slice(i, i + STAT_BATCH).map(holds))).includes(false)) {
        logger.debug('The folders of a store have changed since they were walked for the names of hard links', { folder });
        return false;
      }
    }
    checked.set(folder, { walk, at });
    return true;
  });
}

/** What a look at the names of one file found. */
interface NamesSeen {
  markdown: MarkdownNameAnswer;
  /** The absolute path of every name found, the file's own included. All there are in the stores only when `every` was asked for. */
  paths: Set<string>;
  /** A part of a store could not be looked at, or the disk kept changing, so there may be more. */
  incomplete: boolean;
  /** As many names were found as the disk says the file has, so there is no other one anywhere. */
  all: boolean;
  /** The absolute paths of what could not be looked at. */
  unread: string[];
  /** The disk kept changing, so that a later look may find what this one did not. */
  restless: boolean;
}

/**
 * One look for {@link markdownNameOnDisk}, which stops at the first Markdown name,
 * or for {@link namesOnDisk} (`every`), which does not; `changed` when the disk
 * changed under it, or under the walk it went by.
 */
async function lookForNames(absolutePath: string, folders: readonly string[], every: boolean): Promise<NamesSeen | 'changed'> {
  const file = await fs.stat(absolutePath, { bigint: true });
  const paths = new Set<string>();
  if (Number(file.nlink) < 2) return { markdown: 'no', paths, incomplete: false, all: true, unread: [], restless: false };
  const real = await fs.realpath(absolutePath);
  const reached = await Promise.all(folders.map(async (folder) => {
    try {
      const at = await fs.realpath(folder);
      const own = isAtOrIn(at, real);
      // A hard link never crosses devices, so a store on another one has no name of the file.
      return own || (await fs.stat(at, { bigint: true })).dev === file.dev ? [{ at, own }] : [];
    } catch (error) {
      // A store whose folder is away (a drive unplugged) has no name to read the file by.
      if (isGone(error)) return [];
      throw error;
    }
  }));
  const names = new Set<string>();
  const walked = new Map<string, FolderWalk>();
  const unread: string[] = [];
  let incomplete = false;
  let all = false;
  let markdown = false;
  const seenSoFar = (answer: MarkdownNameAnswer): NamesSeen => ({ markdown: answer, paths, incomplete, all, unread, restless: false });
  for (const { at } of reached.flat().sort((a, b) => Number(b.own) - Number(a.own))) {
    // A store in a folder of another one has been walked with it.
    if ([...walked.keys()].some((folder) => isAtOrIn(folder, at))) continue;
    const walk = await walkFor(at, file);
    walked.set(at, walk);
    incomplete ||= walk.incomplete;
    unread.push(...walk.unread.map((relativePath) => path.join(at, relativePath)));
    // Asked for every name, a file of any kind that could not be looked at may be one.
    if (every && walk.unreadFiles.length > 0) {
      incomplete = true;
      unread.push(...walk.unreadFiles.map((relativePath) => path.join(at, relativePath)));
    }
    const seen = walk.files.get(keyOf(file));
    markdown ||= seen?.markdown ?? false;
    if (markdown && !every) return seenSoFar('yes');
    // A name was made or removed while the walk went on.
    if (seen && seen.ctimeNs !== file.ctimeNs) return 'changed';
    for (const name of seen?.names ?? []) names.add(name);
    for (const relativePath of seen?.paths ?? []) paths.add(path.join(at, relativePath));
    if (names.size < Number(file.nlink)) continue;
    // There is no name left for a place that could not be looked at.
    incomplete = false;
    all = true;
    // Where the names are is wanted too, and a folder that moved has taken its own along.
    if (every) break;
    return seenSoFar('no');
  }
  if (incomplete && !every) return seenSoFar('unknown');
  for (const [folder, walk] of walked) {
    if (await stillHolds(folder, walk)) continue;
    if (walks.peek(folder) === walk) walks.delete(folder);
    return 'changed';
  }
  logger.debug('Looked at the names a file has in the stores', { absolutePath, nlink: Number(file.nlink), named: names.size, markdown });
  return seenSoFar(markdown ? 'yes' : incomplete ? 'unknown' : 'no');
}

/** {@link lookForNames} until the disk holds still for one look. */
async function lookAtNames(absolutePath: string, folders: readonly string[], every: boolean): Promise<NamesSeen> {
  const nothingKnown: NamesSeen = { markdown: 'unknown', paths: new Set(), incomplete: true, all: false, unread: [], restless: false };
  try {
    for (let look = 0; look < MAX_LOOKS; look += 1) {
      const answer = await lookForNames(absolutePath, folders, every);
      if (answer !== 'changed') return answer;
    }
    logger.warn('The names of a hard link kept changing while they were looked for', { absolutePath });
    return { ...nothingKnown, restless: true };
  } catch (error) {
    if (isGone(error)) return { markdown: 'no', paths: new Set(), incomplete: false, all: false, unread: [], restless: false };
    logger.warn('The names of a hard link could not be looked for', { absolutePath, error: getErrorMessage(error) });
    return nothingKnown;
  }
}

/**
 * Whether the file at a path has a Markdown name in one of these store folders.
 * `maybeElsewhere`: there is a store that is not looked at, so "no" stands only when as many
 * names were found as the disk says the file has; else the answer is `unknown`.
 */
export async function markdownNameOnDisk(
  absolutePath: string, folders: readonly string[], { maybeElsewhere = false }: { maybeElsewhere?: boolean } = {},
): Promise<MarkdownNameAnswer> {
  const { markdown, all } = await lookAtNames(absolutePath, folders, false);
  if (markdown !== 'no' || all || !maybeElsewhere) return markdown;
  logger.debug('A name of a file may be in a store that is not looked at', { absolutePath });
  return 'unknown';
}

/**
 * Every name the file at a path has in these store folders, its own included, as
 * real absolute paths; none for a file with one name. `incomplete` when a folder
 * that may hold another could not be looked at (`unread`) or the disk kept changing
 * (`restless`), and not when `all` its names were found.
 */
export async function namesOnDisk(absolutePath: string, folders: readonly string[]): Promise<Omit<NamesSeen, 'markdown' | 'paths'> & { paths: string[] }> {
  const { paths, incomplete, all, unread, restless } = await lookAtNames(absolutePath, folders, true);
  return { paths: [...paths], incomplete, all, unread, restless };
}
