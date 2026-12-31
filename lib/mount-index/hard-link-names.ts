/**
 * The other names of a file in a folder-backed store, and what they say about
 * who may read it.
 *
 * `notes.txt` has no frontmatter of its own to close it to characters, but as a
 * hard link of `notes.md` it holds the same text. Left open, it would be the way
 * round `character_read: false`. So a file with a Markdown name anywhere among
 * its hard links is read for frontmatter under every name. The links repository
 * has the same rule for text the database holds (`memberPolicy`).
 *
 * Two things say that a file has another name: the hard-link group Quilltap
 * records when it makes the link (`linkGroupId`), and, for a link made outside
 * Quilltap, the inode. A group outlives its hard link, though: an editor that
 * saves by replacing the file leaves a file of its own under the old name. So a
 * group is enough to read a file's *own* text for frontmatter, which such a file
 * may still hold, and only the inode lets one file's text close another name.
 * The index does not hold every name (the store's patterns can leave `notes.md`
 * out), so the disk is asked as well (`names-on-disk.ts`).
 *
 * A closed file can lose its Markdown name: it is converted, moved or copied
 * without it, or the name is deleted. Its flags then keep it closed, and new text
 * is read for frontmatter while they do (`isClosedBeyondPath`).
 *
 * All of it matters only for text that closes something, so it is asked only then.
 *
 * @module mount-index/hard-link-names
 */

import { promises as fs, type BigIntStats } from 'fs';
import path from 'path';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { DEFAULT_DOCUMENT_POLICY, isClosedBeyondPath, policyFor, strictestPolicy, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { LinkPolicyFlags } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { getErrorMessage } from '@/lib/error-utils';
import { isJobChild } from '@/lib/process/runtime';
import { callParent } from '@/lib/process/parent-call';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import { resolveInside } from '@/lib/paths/resolve-inside';
import { createCache } from '@/lib/utils/cache';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { checkBasePathAvailability } from './base-path-availability';
import { markdownNameOnDisk, type MarkdownNameAnswer } from './names-on-disk';
import { storeMayBeRead } from './capabilities';
import { detectNativeText } from './path-utils';
import { resolveFsEntry } from './resolve-fs-absolute';
import { sameStorePath } from './store-path-fold';

const logger = createServiceLogger('MountIndex:HardLinkNames');

/** The flags of an entry, as a policy. */
export const flagsOf = (
  { allowEmbed, allowCharacterRead, allowCharacterWrite }: Pick<DocMountFileLinkWithContent, 'allowEmbed' | 'allowCharacterRead' | 'allowCharacterWrite'>,
): DocumentPolicy => ({ embed: allowEmbed, characterRead: allowCharacterRead, characterWrite: allowCharacterWrite });

const isMarkdown = (relativePath: string): boolean => detectNativeText(relativePath) === 'markdown';

/** How many entries are held against the disk at once in a search by inode. */
const STAT_BATCH = 64;

/** A file on disk whose other names are asked for. */
export interface NamedFile {
  absolutePath: string;
  bytes: Buffer;
  /** Its hash, as the index would hold it. */
  sha256: string;
  /** How many names the disk has for it (`Stats.nlink`). */
  nlink: number;
  /** The file's own entry as it was before this pass, when it has one. */
  entry: Pick<DocMountFileLinkWithContent, 'id' | 'linkGroupId' | 'sha256'> | null;
  /** Look for other names by the inode even when the bytes are not new to the index. */
  anyHash?: boolean;
}

/** What a file's other names mean for its text. */
export interface OtherNames {
  /**
   * Whether one of them is Markdown, so that the text has frontmatter whatever
   * name it is read by. `unknown` is for the moment only: it may close a file for
   * whoever asks now, and one that is taken out of reach of its other names for
   * good, but is never written to the entry of a file that can be asked about again.
   */
  markdown: MarkdownNameAnswer;
  /** The entries of the names that are this very file on disk. */
  sameFile: DocMountFileLinkWithContent[];
}

/** Whether a text, read as Markdown, closes a file in any way. */
export function textCloses(text: string): boolean {
  const { embed, characterRead, characterWrite } = policyFor(null, 'markdown', text);
  return !(embed && characterRead && characterWrite);
}

/** Whether a file is at a path whose bytes are not the ones of this hash. One that cannot be read counts. */
export async function holdsOtherBytes(absolutePath: string, sha256: string | undefined): Promise<boolean> {
  try {
    return sha256OfBuffer(await fs.readFile(absolutePath)) !== sha256;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/**
 * Whether the name at a path is a Markdown one of a file that has others, and whose
 * text closes it: what the others would lose with it. Not for a symbolic link, of
 * which only the link goes, nor for a cloud placeholder, which is not downloaded for this.
 */
export async function isMarkdownNameOfClosedLink(absolutePath: string): Promise<boolean> {
  if (!isMarkdown(absolutePath)) return false;
  try {
    const stat = await fs.lstat(absolutePath);
    if (!stat.isFile() || stat.nlink < 2 || isEvictedCloudPlaceholder(stat)) return false;
    return textCloses(await fs.readFile(absolutePath, 'utf-8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * The index entries of the other names of the file at a path, in every store and
 * whoever made the hard links: what a write in place changes beside that path. The
 * disk is asked and not the group, which outlives a hard link that was split. None
 * for a symbolic link, and for a file that is not there.
 *
 * @throws a failed read of the index, inside `withStrictRepositoryFailures`
 */
export async function otherEntriesOfFile(store: DocMountPoint, relativePath: string): Promise<DocMountFileLinkWithContent[]> {
  const absolutePath = await resolveFsEntry(store, relativePath);
  try {
    if ((await fs.lstat(absolutePath)).nlink < 2) return [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const others = (await entriesOfFile(absolutePath, {}))
    .filter((entry) => !(entry.mountPointId === store.id && sameStorePath(entry.relativePath, relativePath)));
  logger.debug('Looked for the index entries of the other names of a file', { mountPointId: store.id, relativePath, found: others.length });
  return others;
}

/** The other names of a file; none when its text closes nothing, whatever they are. */
export async function otherNamesOf(file: NamedFile): Promise<OtherNames> {
  const none: OtherNames = { markdown: 'no', sameFile: [] };
  if (!file.entry?.linkGroupId && file.nlink < 2) return none;
  if (!textCloses(file.bytes.toString('utf-8'))) return none;
  const group = file.entry?.linkGroupId
    ? await getRepositories().docMountFileLinks.findByLinkGroupId(file.entry.linkGroupId)
    : [];
  // An entry of another name may be older than the text, at any earlier hash, so
  // new bytes are looked for by the inode alone. Names of bytes the index has
  // already are at the same hash, or are about to be indexed themselves.
  const sameFile = file.nlink < 2 ? [] : await entriesOfFile(
    file.absolutePath, file.entry?.sha256 === file.sha256 && !file.anyHash ? { sha256: file.sha256, also: group } : {});
  const others = (names: DocMountFileLinkWithContent[]) => names.filter((name) => name.id !== file.entry?.id);
  const isIndexedAsMarkdown = hasMarkdownName([...others(group), ...others(sameFile)]);
  // Its own Markdown name says all that another one could.
  const askDisk = !isIndexedAsMarkdown && file.nlink > 1 && !isMarkdown(file.absolutePath);
  const names: OtherNames = {
    markdown: isIndexedAsMarkdown ? 'yes' : askDisk ? await markdownNameInStores(file.absolutePath) : 'no',
    sameFile: others(sameFile),
  };
  logger.debug('Looked for the other names of a file whose text closes it', {
    group: file.entry?.linkGroupId ?? null, nlink: file.nlink, markdown: names.markdown, sameFile: names.sameFile.length,
  });
  return names;
}

/**
 * Whether the file at a path has a Markdown name in any folder-backed store, indexed or
 * not. A store that is out of sight is not looked at. While there is one, a file with a
 * name that no other store has is `unknown`: whoever asks closes it, as for a folder that
 * cannot be read, whether that store has the name or not.
 */
export async function markdownNameInStores(absolutePath: string): Promise<MarkdownNameAnswer> {
  const { seen, unseen } = await foldersOfStores();
  return markdownNameOnDisk(absolutePath, seen, { maybeElsewhere: unseen });
}

/**
 * The entries that name the very file at a path: the same inode, not only the
 * same bytes. Every folder-backed store's entries are held against the disk,
 * unless `sha256` narrows it to those of that hash (and `also`).
 */
async function entriesOfFile(
  absolutePath: string,
  { sha256, also = [] }: { sha256?: string; also?: DocMountFileLinkWithContent[] },
): Promise<DocMountFileLinkWithContent[]> {
  const { docMountFileLinks } = getRepositories();
  const stores = await folderBackedStores();
  const found = new Map(also.map((entry) => [entry.id, entry]));
  const look = sha256 !== undefined
    ? [await docMountFileLinks.findBySha256(sha256)]
    : await Promise.all([...stores.keys()].map((id) => docMountFileLinks.findByMountPointId(id)));
  for (const entry of look.flat()) found.set(entry.id, entry);
  const candidates = [...found.values()].filter((entry) => entry.source !== 'database' && stores.has(entry.mountPointId));

  const file = await inodeAt(absolutePath);
  if (file === null) return [];
  const same: DocMountFileLinkWithContent[] = [];
  for (let i = 0; i < candidates.length; i += STAT_BATCH) {
    const batch = candidates.slice(i, i + STAT_BATCH);
    const matches = await Promise.all(batch.map(async (entry) =>
      isSameInode(file, await inodeOfEntry(stores.get(entry.mountPointId)!.basePath, entry.relativePath))));
    same.push(...batch.filter((_, index) => matches[index]));
  }
  return same;
}

/** Every store whose files are on disk, the ones that are out of sight included and last. */
async function everyFolderStore(): Promise<DocMountPoint[]> {
  const stores = (await getRepositories().docMountPoints.findAll()).filter((store) => store.mountType !== 'database' && store.basePath);
  return [...stores.filter(storeMayBeRead), ...stores.filter((store) => !storeMayBeRead(store))];
}

/** Every store whose files are on disk and that may be looked at (`storeMayBeRead`), by its id. */
export async function folderBackedStores(): Promise<Map<string, DocMountPoint>> {
  return new Map((await everyFolderStore()).filter(storeMayBeRead).map((store) => [store.id, store]));
}

/** The folders of the stores that may be looked at, and whether there is one that may not. */
async function foldersOfStores(): Promise<{ seen: string[]; unseen: boolean }> {
  const stores = await everyFolderStore();
  return { seen: stores.filter(storeMayBeRead).map((store) => store.basePath), unseen: !stores.every(storeMayBeRead) };
}

/**
 * {@link folderBackedStores} with the ones that are out of sight, which come last. **Only
 * for a change that Quilltap is about to make to a file with more than one name**: a write
 * in place changes every name, and the delete of a Markdown name opens the others. It is
 * the one look at such a store's folder. It reads no file there and says of the store only
 * that it has the file; it is made only when the disk counts more names than the other
 * stores have, on the same disk, and what it found is kept for up to an hour (`names-on-disk.ts`).
 */
export async function folderStoresWithNamesToChange(): Promise<Map<string, DocMountPoint>> {
  return new Map((await everyFolderStore()).map((store) => [store.id, store]));
}

type Inode = { dev: bigint; ino: bigint };

/** What the disk knows a file by; null when no file can be reached there. */
async function inodeAt(absolutePath: string): Promise<Inode | null> {
  try {
    const { dev, ino } = await fs.stat(absolutePath, { bigint: true });
    return { dev, ino };
  } catch {
    return null;
  }
}

/** {@link inodeAt} for the file an entry names. */
async function inodeOfEntry(basePath: string, relativePath: string): Promise<Inode | null> {
  const absolutePath = await resolveInside(basePath, relativePath, { realpath: true }).catch(() => null);
  return absolutePath === null ? null : inodeAt(absolutePath);
}

const isSameInode = (one: Inode | null, two: Inode | null): boolean =>
  one !== null && two !== null && one.dev === two.dev && one.ino === two.ino;

/**
 * Make a file's hard-link group what the disk says it is, for a store about to
 * take its files into the database. There the group is all that is left of a hard
 * link, and a write through one member rewrites them all, whatever store it is in.
 * So where the group names more than one file, this file and its other names go
 * into a group of their own ({@link leaveOtherFiles}), and a name of this very file
 * joins it where the text closes one name and only a Markdown one says so.
 */
export async function settleHardLinkGroup(
  store: Pick<DocMountPoint, 'id' | 'basePath'>,
  entry: DocMountFileLinkWithContent,
  file: Omit<NamedFile, 'entry'>,
): Promise<OtherNames> {
  const { docMountFileLinks } = getRepositories();
  if (file.nlink < 2 && !entry.linkGroupId) return { markdown: 'no', sameFile: [] };
  // Read again: an earlier file of the store may have taken this one into its group, or out of it.
  let linkGroupId = (await docMountFileLinks.findByIdWithContent(entry.id))?.linkGroupId ?? null;
  if (linkGroupId) linkGroupId = await leaveOtherFiles(entry, file, linkGroupId);

  const names = await otherNamesOf({ ...file, entry: { id: entry.id, sha256: entry.sha256, linkGroupId } });
  if (names.markdown === 'no' && !isMarkdown(entry.relativePath)) return names;
  for (const name of names.sameFile) {
    if (name.mountPointId !== store.id || (linkGroupId !== null && name.linkGroupId === linkGroupId)) continue;
    logger.debug('Bound two names of one closed file into a hard-link group', {
      mountPointId: store.id, relativePath: entry.relativePath, name: name.relativePath,
    });
    linkGroupId = await docMountFileLinks.bindLinkGroup(entry.id, name.id);
  }
  return names;
}

/**
 * Take a file and its other names out of a hard-link group that names other files
 * too: a hard link that an editor saved by replacing the file, in this store or in
 * another. The names of one file stay together, whichever of them is asked first,
 * and so do the ones left behind. A member the disk cannot answer for (its store is
 * database-backed, or its folder is away) is this file when it holds the same bytes.
 * Answers the group the file is in afterwards.
 */
async function leaveOtherFiles(
  entry: DocMountFileLinkWithContent,
  file: Pick<NamedFile, 'absolutePath' | 'sha256'>,
  linkGroupId: string,
): Promise<string | null> {
  const { docMountFileLinks } = getRepositories();
  const stores = await folderBackedStores();
  const own = await inodeAt(file.absolutePath);
  const names: DocMountFileLinkWithContent[] = [];
  const others: DocMountFileLinkWithContent[] = [];
  for (const member of await docMountFileLinks.findByLinkGroupId(linkGroupId)) {
    if (member.id === entry.id) continue;
    const store = stores.get(member.mountPointId);
    const theirs = store ? await inodeOfEntry(store.basePath, member.relativePath) : null;
    const isThisFile = own !== null && theirs !== null ? isSameInode(own, theirs) : member.sha256 === file.sha256;
    (isThisFile ? names : others).push(member);
  }
  if (others.length === 0) return linkGroupId;
  for (const name of [entry, ...names]) await docMountFileLinks.clearLinkGroup(name.id);
  let ownGroupId: string | null = null;
  for (const name of names) ownGroupId = await docMountFileLinks.bindLinkGroup(entry.id, name.id);
  logger.info('A hard-link group names more than one file on disk; divided it', {
    mountPointId: entry.mountPointId, relativePath: entry.relativePath, linkGroupId, ownGroupId, names: names.length, others: others.length,
  });
  return ownGroupId;
}

/**
 * Whether an entry that says its bytes are in the database has other bytes on disk.
 * In earlier versions the conversion of another store wrote its text to every name of a
 * hard link, the ones in this store included, and the file here can have been saved since. Asked
 * of a hard link only: an upload is never one, and its bytes are the only copy.
 */
export async function hardLinkDiffersOnDisk(
  store: Pick<DocMountPoint, 'id' | 'basePath'>,
  entry: Pick<DocMountFileLinkWithContent, 'relativePath' | 'linkGroupId' | 'sha256'>,
): Promise<boolean> {
  if (!entry.linkGroupId || (await inodeOfEntry(store.basePath, entry.relativePath)) === null) return false;
  const bytes = await resolveInside(store.basePath, entry.relativePath, { realpath: true })
    .then((absolutePath) => fs.readFile(absolutePath))
    // It is there and cannot be read, which the caller's own read reports.
    .catch(() => null);
  const differs = bytes === null || sha256OfBuffer(bytes) !== entry.sha256;
  logger.debug('Compared a hard link held in the database with its file on disk', {
    mountPointId: store.id, relativePath: entry.relativePath, differs,
  });
  return differs;
}

/** Whether a file's own name, its folder or its entry has its text read for frontmatter, whatever its other names are. */
const readsAsMarkdownItself = (relativePath: string, entry: DocMountFileLinkWithContent | null): boolean =>
  isMarkdown(relativePath) || isUnderDisguisesFolder(relativePath) || (entry !== null && isClosedBeyondPath(relativePath, flagsOf(entry)));

/**
 * Whether another name of a file is Markdown, for {@link policyAsHardLink}: its link
 * group's, or one on disk, indexed or not. Not asked where the file is read as
 * Markdown anyway or its text closes nothing. {@link otherNamesOf} would find the
 * entries of all the names besides, which takes a look at every file of every store.
 */
export async function hasMarkdownNameElsewhere(
  relativePath: string,
  { absolutePath, bytes, nlink, entry }: Omit<NamedFile, 'entry' | 'sha256'> & { entry: DocMountFileLinkWithContent | null },
): Promise<MarkdownNameAnswer> {
  if (readsAsMarkdownItself(relativePath, entry) || (!entry?.linkGroupId && nlink < 2) || !textCloses(bytes.toString('utf-8'))) return 'no';
  const group = entry?.linkGroupId ? await getRepositories().docMountFileLinks.findByLinkGroupId(entry.linkGroupId) : [];
  if (hasMarkdownName(group)) return 'yes';
  return nlink > 1 ? markdownNameInStores(absolutePath) : 'no';
}

/**
 * What closes a file whose bytes are about to be put under another name or in
 * another store, for whoever puts them there (`closedAs`): its entry's flags while the
 * entry is of these very bytes, and what the text asks for where the file's own
 * name or another one (`markdown`) is Markdown, whenever that name was saved. A file from
 * `Disguises/` is closed there by where it is, whatever it says, so its entry
 * says nothing of the text. The text alone answers, under any name.
 *
 * So does the text of a file on disk (`onDisk`) that is a closed Markdown file
 * another program has renamed, when no scan has met the new name: its entry is
 * missing, or is that of the file that had the path before, and where the bytes go
 * next nothing can ask again ({@link isClosedFileRenamed}, as the read gates and
 * the indexer ask). Null for bytes the database holds, which no other program renames.
 */
export async function policyAsHardLink(
  relativePath: string,
  file: Pick<NamedFile, 'bytes' | 'sha256'> & { onDisk: { mountPointId: string; absolutePath: string } | null },
  entry: DocMountFileLinkWithContent | null,
  markdown: MarkdownNameAnswer,
): Promise<DocumentPolicy> {
  const closedByEntry = entry !== null && isClosedBeyondPath(relativePath, flagsOf(entry));
  const readsAsMarkdown = markdown !== 'no' || readsAsMarkdownItself(relativePath, entry)
    // An entry of these very bytes was made by a pass that asked already.
    || (file.onDisk !== null && entry?.sha256 !== file.sha256 && await isClosedFileRenamed(
      file.onDisk.mountPointId, relativePath, { absolutePath: file.onDisk.absolutePath, bytes: file.bytes, sha256: file.sha256 }));
  return strictestPolicy(
    closedByEntry && entry.sha256 === file.sha256 ? flagsOf(entry) : DEFAULT_DOCUMENT_POLICY,
    // By no path: the folder a file leaves has no say in what its text asks for.
    readsAsMarkdown ? policyFor(null, 'markdown', file.bytes.toString('utf-8')) : DEFAULT_DOCUMENT_POLICY,
  );
}

/**
 * The flags to close when text that `closedAs` closes is put at a path, for the
 * writer that makes the entry: it is then never open, and nothing of it is queued
 * for embedding. None for a Markdown path, whose text says so itself, and none is
 * ever opened.
 */
export function flagsToClose(relativePath: string, closedAs: DocumentPolicy | undefined): Partial<LinkPolicyFlags> {
  if (!closedAs || isMarkdown(relativePath)) return {};
  return {
    ...(closedAs.embed ? {} : { allowEmbed: false }),
    ...(closedAs.characterRead ? {} : { allowCharacterRead: false }),
    ...(closedAs.characterWrite ? {} : { allowCharacterWrite: false }),
  };
}

/** Whether what closes an entry is, or may be, its text read as Markdown. */
export const isClosedAsMarkdown = (entry: DocMountFileLinkWithContent): boolean =>
  !(entry.allowEmbed && entry.allowCharacterRead && entry.allowCharacterWrite)
  && detectNativeText(entry.relativePath) !== null
  && (isMarkdown(entry.relativePath) || isUnderDisguisesFolder(entry.relativePath) || isClosedBeyondPath(entry.relativePath, flagsOf(entry)));

/**
 * A file on disk as it was seen: its number, and when the disk says it was made
 * (`birthtimeNs`). The next file to get the number was made later; whether a
 * rename keeps the time depends on the disk ({@link keepsTimeOfBirth}). Null where
 * the disk does not say.
 */
type FileSeen = Inode & { born: bigint | null };

const fileSeen = ({ dev, ino, birthtimeNs }: BigIntStats): FileSeen => ({ dev, ino, born: birthtimeNs > BigInt(0) ? birthtimeNs : null });

/** The last time a closed file was seen at its path, and which file on disk it was. */
interface SeenInPlace {
  file: FileSeen;
  at: number;
}

/**
 * {@link SeenInPlace} by the id of the entry. Kept in the memory of the server
 * process, whose scanner and folder watcher fill it, so it is empty after a restart.
 */
const seenInPlace = createCache<SeenInPlace>('mount-index.closed-in-place', { maxEntries: 10_000 });

/** How much older than a sighting a change on disk must be to have come before it: disks keep coarse time. */
const CLOCK_SLACK_MS = 2_000;

/** Note that a closed file is at its path, as a look that began `at` found it. */
export async function noteClosedInPlace(entry: DocMountFileLinkWithContent, absolutePath: string, at: number): Promise<void> {
  if (!isClosedAsMarkdown(entry)) return;
  const stat = await fs.stat(absolutePath, { bigint: true }).catch(() => null);
  if (stat) seenInPlace.set(entry.id, { file: fileSeen(stat), at });
}

/** A closed file whose entry has gone. */
interface GoneFile {
  /** Null when it had not been seen since the server started. */
  seen: SeenInPlace | null;
  mountPointId: string;
  goneAt: number;
}

/** How long a new file in the same store, though another one on disk, counts as a closed one that went: moved there by a copy and a delete. */
const REPLACED_WITHIN_MS = 60_000;

/**
 * Files closed as Markdown whose entries have gone, by hash. Kept long enough for
 * the scans of all the stores: one moved to another store is known there as the
 * same file on disk.
 */
const recentlyGone = createCache<GoneFile[]>('mount-index.closed-entries-gone', { maxEntries: 1_000, ttlMs: 60 * 60_000 });
/** How many files of one text are remembered. */
const MAX_GONE_PER_TEXT = 16;

/** Told of every entry of a file on disk that is removed because the file is gone, for {@link isClosedFileRenamed}. */
export function noteEntryGone(entry: DocMountFileLinkWithContent): void {
  if (entry.source === 'database' || !isClosedAsMarkdown(entry)) return;
  const gone: GoneFile = { seen: seenInPlace.peek(entry.id) ?? null, mountPointId: entry.mountPointId, goneAt: Date.now() };
  recentlyGone.set(entry.sha256, [gone, ...(recentlyGone.peek(entry.sha256) ?? [])].slice(0, MAX_GONE_PER_TEXT));
}

/** A file on disk as plain text: it crosses to the parent. */
const fileKey = ({ dev, ino }: Inode): string => `${dev}:${ino}`;

/**
 * The file at a path ({@link forgetFreedFile}'s key), when the path is its only
 * name: taking the name off the disk then frees its number for the next file the
 * disk makes. Null for a symbolic link, of which only the link goes, for a file
 * with another hard link, which lives on under it, and for one that cannot be
 * looked at. Asked just before the name is removed; a hard link made in between
 * is not seen.
 */
export async function fileWithOneName(absolutePath: string): Promise<string | null> {
  try {
    const stat = await fs.lstat(absolutePath, { bigint: true });
    return stat.isFile() && stat.nlink === BigInt(1) ? fileKey(stat) : null;
  } catch {
    return null;
  }
}

/**
 * Forget the closed files that were last seen as a file Quilltap itself has just
 * removed for good ({@link fileWithOneName}, and an unlink that succeeded). Such a
 * file is under no other name, and the disk hands its number to a file it makes
 * later, which {@link hasSameNumber} would take for the closed one when it holds
 * the same text (#1169), where no time of birth can be trusted to tell them apart
 * ({@link isBornLater}). True of every file remembered at that number, whenever it
 * went: the number was free to be given again. One that was never seen at its path
 * stays remembered, since nothing says which file it was, and so does one that
 * another program deleted.
 */
export function forgetFreedFile(freed: string): void {
  let forgotten = 0;
  for (const sha256 of recentlyGone.keys()) {
    const gone = recentlyGone.peek(sha256);
    if (!gone) continue;
    const kept = gone.filter(({ seen }) => seen === null || fileKey(seen.file) !== freed);
    if (kept.length === gone.length) continue;
    forgotten += gone.length - kept.length;
    if (kept.length === 0) recentlyGone.delete(sha256);
    else recentlyGone.set(sha256, kept);
  }
  if (forgotten > 0) logger.debug('Forgot closed files that Quilltap removed from the disk itself', { freed, forgotten });
}

/**
 * Whether a file with a closed one's text may be the very file, by its number on
 * disk; not by the disk's own, which can change when a drive is plugged in again.
 * One that was never seen may be any file. The number alone does not say it is the
 * file: {@link isBornLater}.
 */
const hasSameNumber = (file: Inode | null, seen: SeenInPlace | null): boolean =>
  seen === null || (file !== null && file.ino === seen.file.ino);

/**
 * The kinds of disk (`statfs` type, on Linux) whose time of birth is the file's for
 * good: ext2/3/4, XFS, Btrfs and tmpfs. They are also the ones that give a freed
 * number to the next file. Left out on purpose, with every other platform: APFS and
 * NTFS do not give a number again, macOS lowers a time of birth when an earlier
 * modification time is set, NTFS gives a renamed file the time of the name it takes
 * (tunneling), overlayfs gives a file from a lower layer a new one with its old
 * number when it is first renamed, and a network or FUSE disk may make one up.
 */
const BIRTH_IS_FOR_GOOD_ON: ReadonlySet<bigint> = new Set([0xef53, 0x58465342, 0x9123683e, 0x01021994].map(BigInt));

/**
 * Whether the disk the file at a path is on keeps the time a file was made, so
 * that a later time of birth is another file: only a disk in
 * {@link BIRTH_IS_FOR_GOOD_ON}, and one that cannot be asked counts as none. Even
 * there the time can be a copy of the `ctime`, which a rename changes, where
 * `statx` cannot be called (libuv then fills it in so). Such a copy always equals
 * the `ctime`. So a time of birth that differs from the `ctime` of its own file is
 * a kept one, and so is that of the folder the file is in, on the same disk, which
 * got a later `ctime` when the file was put there. False when neither shows it: a
 * file and its folder made in the same moment, or `statx` out of reach.
 */
async function keepsTimeOfBirth(absolutePath: string, stat: BigIntStats): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  const disk = await fs.statfs(absolutePath, { bigint: true }).catch(() => null);
  if (disk === null || !BIRTH_IS_FOR_GOOD_ON.has(disk.type)) return false;
  if (stat.birthtimeNs !== stat.ctimeNs) return true;
  const folder = await fs.stat(path.dirname(absolutePath), { bigint: true }).catch(() => null);
  return folder !== null && folder.dev === stat.dev && folder.birthtimeNs > BigInt(0) && folder.birthtimeNs !== folder.ctimeNs;
}

/**
 * Whether a file that has a closed one's number is another file all the same: the
 * disk gives the number of a file that is gone to the next one it makes (#1169),
 * and that one was made later than the closed one. Only where both times are
 * known, the new one is the later (both from the disk's clock, never the
 * server's), and the disk is known to keep them ({@link keepsTimeOfBirth}, asked
 * only then); otherwise the number decides, and the file counts as the closed one.
 */
async function isBornLater(absolutePath: string, stat: BigIntStats, seen: SeenInPlace): Promise<boolean> {
  const { born } = fileSeen(stat);
  if (born === null || seen.file.born === null || born <= seen.file.born) return false;
  return keepsTimeOfBirth(absolutePath, stat);
}

/**
 * Whether a file was there beside a closed one of the same text, and so is not
 * that one renamed: it is another file on disk, and nothing has happened to it
 * since the closed one was last seen at its path. By the number alone: a new file
 * that was given the closed one's number has a `ctime` later than that. A rename, and the removal of
 * another name of the file, change its `ctime`; the rename of a folder above it
 * does not, so where the closed one was never seen nothing tells the two apart. A
 * copy made since is not told from a move to another disk. Both count as the closed file.
 */
function wasThereBeside(file: Inode & { ctimeMs: number }, seen: SeenInPlace | null): boolean {
  return seen !== null && !hasSameNumber(file, seen) && file.ctimeMs < seen.at - CLOCK_SLACK_MS;
}

/** A file on disk that {@link isClosedFileRenamed} is asked about. Plain data: it crosses to the parent. */
export interface RenamedCandidate {
  mountPointId: string;
  relativePath: string;
  absolutePath: string;
  sha256: string;
}

/**
 * Whether a file on disk the index has not met is one it knew closed as
 * Markdown, renamed or moved by another program. The entry under the old name is
 * all that said so, and it goes when the new one comes. In a scan the old entry
 * is still there and its file is not; the folder watcher, or a scan of the store
 * the file has left, can remove it first ({@link noteEntryGone}). A file that was
 * edited as well as renamed is not known again, and a second file with the same
 * text that was there all along is a file of its own ({@link wasThereBeside}).
 *
 * The parent process answers, since it alone remembers. When the job child cannot
 * ask it, the file counts as closed.
 */
export async function isClosedFileRenamed(
  mountPointId: string,
  relativePath: string,
  { absolutePath, bytes, sha256 }: Pick<NamedFile, 'absolutePath' | 'bytes' | 'sha256'>,
): Promise<boolean> {
  if (isMarkdown(relativePath) || detectNativeText(relativePath) === null || !textCloses(bytes.toString('utf-8'))) return false;
  const candidate: RenamedCandidate = { mountPointId, relativePath, absolutePath, sha256 };
  if (!isJobChild()) return isClosedFileRenamedOnHost(candidate);
  try {
    return await callParent<boolean>('isClosedFileRenamed', candidate);
  } catch (error) {
    logger.warn('Could not ask the parent whether a file is a closed one under another name; it counts as closed', {
      mountPointId, relativePath, error: getErrorMessage(error),
    });
    return true;
  }
}

/** The parent's half of {@link isClosedFileRenamed}: the text is known to close the file. */
export async function isClosedFileRenamedOnHost({ mountPointId, relativePath, absolutePath, sha256 }: RenamedCandidate): Promise<boolean> {
  const stat = await fs.stat(absolutePath, { bigint: true }).catch(() => null);
  const isAnotherFile = (seen: SeenInPlace | null): boolean =>
    stat !== null && wasThereBeside({ dev: stat.dev, ino: stat.ino, ctimeMs: Number(stat.ctimeNs) / 1e6 }, seen);
  const isSameFile = async (seen: SeenInPlace | null): Promise<boolean> =>
    hasSameNumber(stat, seen) && !(stat !== null && seen !== null && await isBornLater(absolutePath, stat, seen));
  const isGoneOne = async (gone: GoneFile): Promise<boolean> => await isSameFile(gone.seen)
    || (gone.mountPointId === mountPointId && Date.now() - gone.goneAt < REPLACED_WITHIN_MS && !isAnotherFile(gone.seen));
  let from: string | null = null;
  for (const gone of recentlyGone.peek(sha256) ?? []) {
    if (!await isGoneOne(gone)) continue;
    from = '(entry already removed)';
    break;
  }
  if (from === null) {
    const stores = await folderBackedStores();
    for (const entry of await getRepositories().docMountFileLinks.findBySha256(sha256)) {
      const store = stores.get(entry.mountPointId);
      if (!store || entry.source === 'database' || !isClosedAsMarkdown(entry)) continue;
      if (await hasLeft(store, entry) && !isAnotherFile(seenInPlace.peek(entry.id) ?? null)) from = entry.relativePath;
    }
  }
  if (from !== null) logger.debug('A new file is a closed one under another name; its text still closes it', { mountPointId, relativePath, from });
  return from !== null;
}

/** Whether an entry's bytes are no longer at its path. Not when the store's own folder is away: that says nothing of the file. */
async function hasLeft(store: DocMountPoint, entry: DocMountFileLinkWithContent): Promise<boolean> {
  if (!(await checkBasePathAvailability(store.basePath)).available) return false;
  try {
    const at = Date.now();
    const absolutePath = await resolveInside(store.basePath, entry.relativePath, { realpath: true });
    if (sha256OfBuffer(await fs.readFile(absolutePath)) !== entry.sha256) return true;
    await noteClosedInPlace(entry, absolutePath, at);
    return false;
  } catch (error) {
    logger.debug('A closed file is not at its path any more, or cannot be read there', {
      mountPointId: store.id, relativePath: entry.relativePath, error: getErrorMessage(error),
    });
    return true;
  }
}

/** Whether one of a file's names is Markdown, so that its text has frontmatter. */
export function hasMarkdownName(names: ReadonlyArray<{ relativePath: string }>): boolean {
  return names.some((name) => isMarkdown(name.relativePath));
}

/** The policy of a file with this text at a path; `markdownNamed` when another of its names is Markdown. */
export function policyAmongNames(relativePath: string, fileType: string, text: string, markdownNamed: boolean): DocumentPolicy {
  const own = policyFor(relativePath, fileType, text);
  return markdownNamed ? strictestPolicy(own, policyFor(relativePath, 'markdown', text)) : own;
}

/**
 * Close a file's other names as its text asks, where one of its names is
 * Markdown. For a file just indexed, whose other names may have been indexed
 * before it, when nothing said that their text has frontmatter. It only closes
 * flags: the entries hold what the scan of each name last read. Only the entries
 * of this very file are closed (`OtherNames.sameFile`), never a former hard link
 * that has since become a file of its own.
 */
export async function closeOtherNames(
  relativePath: string,
  text: string,
  { markdown, sameFile }: OtherNames,
): Promise<void> {
  if (markdown !== 'yes' && !isMarkdown(relativePath)) return;
  for (const name of sameFile) {
    const now = flagsOf(name);
    const asked = strictestPolicy(now, policyFor(name.relativePath, 'markdown', text));
    if (asked.embed === now.embed && asked.characterRead === now.characterRead && asked.characterWrite === now.characterWrite) continue;
    await getRepositories().docMountFileLinks.updatePolicyFlags(name.id, {
      allowEmbed: asked.embed, allowCharacterRead: asked.characterRead, allowCharacterWrite: asked.characterWrite,
    });
    logger.debug('Closed another name of a file as the file\'s frontmatter asks', {
      mountPointId: name.mountPointId, relativePath: name.relativePath, linkId: name.id, indexed: relativePath, ...asked,
    });
  }
}
