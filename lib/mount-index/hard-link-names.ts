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
 *
 * All of it matters only for text that closes something, so it is asked only then.
 *
 * @module mount-index/hard-link-names
 */

import { promises as fs } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { DEFAULT_DOCUMENT_POLICY, policyFor, strictestPolicy, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { resolveInside } from '@/lib/paths/resolve-inside';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { detectNativeText } from './path-utils';

const logger = createServiceLogger('MountIndex:HardLinkNames');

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
  /** One of them is Markdown, so the text has frontmatter whatever name it is read by. */
  hasMarkdown: boolean;
  /** The entries of the names that are this very file on disk. */
  sameFile: DocMountFileLinkWithContent[];
}

/** Whether a text, read as Markdown, closes a file in any way. */
export function textCloses(text: string): boolean {
  const { embed, characterRead, characterWrite } = policyFor(null, 'markdown', text);
  return !(embed && characterRead && characterWrite);
}

/** The other names of a file; none when its text closes nothing, whatever they are. */
export async function otherNamesOf(file: NamedFile): Promise<OtherNames> {
  const none: OtherNames = { hasMarkdown: false, sameFile: [] };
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
  const names: OtherNames = { hasMarkdown: hasMarkdownName([...others(group), ...others(sameFile)]), sameFile: others(sameFile) };
  logger.debug('Looked for the other names of a file whose text closes it', {
    group: file.entry?.linkGroupId ?? null, nlink: file.nlink, hasMarkdown: names.hasMarkdown, sameFile: names.sameFile.length,
  });
  return names;
}

/** Whether an entry with a Markdown name, in any store, is the very file at a path. */
export async function hasMarkdownEntry(absolutePath: string): Promise<boolean> {
  return (await entriesOfFile(absolutePath, { markdownOnly: true })).length > 0;
}

/**
 * The entries that name the very file at a path: the same inode, not only the
 * same bytes. Every folder-backed store's entries are held against the disk,
 * unless `sha256` narrows it to those of that hash (and `also`).
 */
async function entriesOfFile(
  absolutePath: string,
  { sha256, also = [], markdownOnly = false }: { sha256?: string; also?: DocMountFileLinkWithContent[]; markdownOnly?: boolean },
): Promise<DocMountFileLinkWithContent[]> {
  const { docMountFileLinks } = getRepositories();
  const stores = await folderBackedStores();
  const found = new Map(also.map((entry) => [entry.id, entry]));
  const look = sha256 !== undefined
    ? [await docMountFileLinks.findBySha256(sha256)]
    : await Promise.all([...stores.keys()].map((id) => docMountFileLinks.findByMountPointId(id)));
  for (const entry of look.flat()) found.set(entry.id, entry);
  const candidates = [...found.values()].filter((entry) => entry.source !== 'database' && stores.has(entry.mountPointId)
    && (!markdownOnly || isMarkdown(entry.relativePath)));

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

/** Every store whose files are on disk, by its id. */
async function folderBackedStores(): Promise<Map<string, DocMountPoint>> {
  return new Map((await getRepositories().docMountPoints.findAll())
    .filter((store) => store.mountType !== 'database' && store.basePath).map((store) => [store.id, store]));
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
  if (file.nlink < 2 && !entry.linkGroupId) return { hasMarkdown: false, sameFile: [] };
  // Read again: an earlier file of the store may have taken this one into its group, or out of it.
  let linkGroupId = (await docMountFileLinks.findByIdWithContent(entry.id))?.linkGroupId ?? null;
  if (linkGroupId) linkGroupId = await leaveOtherFiles(entry, file, linkGroupId);

  const names = await otherNamesOf({ ...file, entry: { id: entry.id, sha256: entry.sha256, linkGroupId } });
  if (!names.hasMarkdown && !isMarkdown(entry.relativePath)) return names;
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
 * The conversion of another store writes its text to every name of a hard link, the
 * ones in this store included, and the file here can have been saved since. Asked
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

/**
 * What closes a file whose bytes go from disk into the database, for
 * {@link keepClosedAsHardLink}: its entry's flags while the entry is of these very
 * bytes, and what the text asks for where the file's own name or another one is
 * Markdown, whenever that name was saved.
 */
export function policyAsHardLink(
  relativePath: string,
  file: Pick<NamedFile, 'bytes' | 'sha256'>,
  entry: DocMountFileLinkWithContent | null,
  names: OtherNames,
): DocumentPolicy {
  return strictestPolicy(
    entry?.sha256 === file.sha256
      ? { embed: entry.allowEmbed, characterRead: entry.allowCharacterRead, characterWrite: entry.allowCharacterWrite }
      : DEFAULT_DOCUMENT_POLICY,
    names.hasMarkdown || isMarkdown(relativePath) ? policyFor(relativePath, 'markdown', file.bytes.toString('utf-8')) : DEFAULT_DOCUMENT_POLICY,
  );
}

/**
 * Keep a file closed that was closed as Markdown, by its own name (`relativePath`)
 * or as a hard link, when its bytes have just been taken into the database under a
 * name with no policy of its own (`now`). It only closes flags.
 */
export async function keepClosedAsHardLink(
  relativePath: string,
  was: DocumentPolicy,
  now: { mountPointId: string; relativePath: string },
): Promise<void> {
  // Under a Markdown name the text says so itself, and a file from `Disguises/` was closed by where it was.
  if (isMarkdown(now.relativePath) || isUnderDisguisesFolder(relativePath)) return;
  if (was.embed && was.characterRead && was.characterWrite) return;
  const { docMountFileLinks } = getRepositories();
  const link = await docMountFileLinks.findByMountPointAndPath(now.mountPointId, now.relativePath);
  if (!link) return;
  const own: DocumentPolicy = { embed: link.allowEmbed, characterRead: link.allowCharacterRead, characterWrite: link.allowCharacterWrite };
  const kept = strictestPolicy(own, was);
  if (kept.embed === own.embed && kept.characterRead === own.characterRead && kept.characterWrite === own.characterWrite) return;
  await docMountFileLinks.updatePolicyFlags(link.id, {
    allowEmbed: kept.embed, allowCharacterRead: kept.characterRead, allowCharacterWrite: kept.characterWrite,
  });
  logger.debug('Kept a file that was closed as Markdown closed in the database', { ...now, from: relativePath, ...kept });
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
 * flags: the entries hold what the scan of each name last read. `names` are the
 * entries of this very file (`OtherNames.sameFile`), never a former hard link that
 * has since become a file of its own.
 */
export async function closeOtherNames(
  relativePath: string,
  text: string,
  names: readonly DocMountFileLinkWithContent[],
): Promise<void> {
  if (names.length === 0 || !hasMarkdownName([{ relativePath }, ...names])) return;
  for (const name of names) {
    const now: DocumentPolicy = { embed: name.allowEmbed, characterRead: name.allowCharacterRead, characterWrite: name.allowCharacterWrite };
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
