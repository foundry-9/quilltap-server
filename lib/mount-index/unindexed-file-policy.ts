/**
 * What characters may do with a file on disk that the index cannot answer for:
 * one with no row (the store's patterns leave it out, or it was put there since
 * the last scan), one saved since its row was made, or one put where the row is
 * that of an upload kept in the database. Asked of a Markdown file, and of a file
 * that is a hard link of one (`hard-link-names.ts`).
 *
 * The gates go by the index row, which carries what the file's frontmatter asks
 * for (`policyFor`). The doc tools read, list and search the disk as it is now,
 * though, so `character_read: false` written outside Quilltap has to hold before
 * the next scan too. This is the one place that reads a file for its policy. A
 * file whose row has its modification time is not read: the row is the answer.
 * The exception is a file with more than one name that is not Markdown by this
 * one: a Markdown name can be given to it without changing that time.
 *
 * @module mount-index/unindexed-file-policy
 */

import path from 'path';
import { promises as fs, type Dirent } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { CLOSED_DOCUMENT_POLICY, DEFAULT_DOCUMENT_POLICY, policyFor, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { opensWithFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import { getErrorMessage } from '@/lib/error-utils';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { resolveInside } from '@/lib/paths/resolve-inside';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { hasMarkdownName, isClosedFileRenamed, markdownNameInStores, textCloses } from './hard-link-names';
import { detectNativeText } from './path-utils';
import { isWriteLeftover } from './write-leftovers';

const logger = createServiceLogger('MountIndex:UnindexedFilePolicy');

type StoreFolder = Pick<DocMountPoint, 'id' | 'mountType' | 'basePath'>;

const isMarkdown = (relativePath: string): boolean => detectNativeText(relativePath) === 'markdown';

/** Answers that mean no file is there to have a policy, a path that leaves the store included. */
const NO_FILE_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG', 'ELOOP', 'PATH_OUTSIDE_BASE']);

/**
 * The policy a file on disk asks for in its own frontmatter, for a path the index
 * has no row at. Null when no file is there, or when its text has no frontmatter
 * (no name of it is Markdown). A Markdown file that is there and cannot be read
 * is closed: nothing says that it is open. So is what a save left beside a
 * document: it holds the document's text, and its name does not say what closes that.
 */
export async function policyOfUnindexedFile(store: StoreFolder, relativePath: string): Promise<DocumentPolicy | null> {
  if (store.mountType === 'database' || !store.basePath) return null;
  if (isWriteLeftover(relativePath)) {
    logger.debug('A file that a save left beside a document is closed to characters', { mountPointId: store.id, relativePath });
    return { ...CLOSED_DOCUMENT_POLICY };
  }
  return isMarkdown(relativePath) ? policyInFile(store, relativePath) : policyOfHardLink(store, relativePath, null);
}

/** What a gate needs to know of a row to tell whether its file has changed since. */
export type IndexedFileRow = Pick<DocMountFileLinkWithContent, 'relativePath' | 'source' | 'lastModified' | 'linkGroupId'>;

/**
 * The policy a file on disk asks for now, when it was saved after its row was
 * made and its text has frontmatter (Markdown by its own name, or by that of a
 * hard link). Null when the row still speaks for the file: a caller holds to the
 * row's flags as well, so a file can be closed by this and never opened. The row
 * of an upload says nothing of a file on disk, which every read prefers to the
 * upload, so a file at its path is asked whenever it was saved.
 */
export async function policyOfFileChangedSince(store: StoreFolder, row: IndexedFileRow): Promise<DocumentPolicy | null> {
  if (store.mountType === 'database' || !store.basePath) return null;
  if (row.source === 'database') return policyOfUnindexedFile(store, row.relativePath);
  try {
    const { mtime, nlink } = await fs.stat(await resolveInside(store.basePath, row.relativePath, { realpath: true }));
    const onlyName = nlink < 2 || isMarkdown(row.relativePath);
    if (onlyName && mtime.getTime() === new Date(row.lastModified).getTime()) return null;
  } catch (error) {
    return policyOfUnreadFile(store, row.relativePath, error);
  }
  return isMarkdown(row.relativePath)
    ? policyInFile(store, row.relativePath)
    : policyOfHardLink(store, row.relativePath, row.linkGroupId ?? null);
}

/**
 * What a file without a Markdown name asks for when another name of it is
 * Markdown (one in its hard-link group, or one on disk in any store, indexed or
 * not), or when it is a closed file that another program has renamed and no scan
 * has met yet (`isClosedFileRenamed`). Null when it is neither, or its text closes
 * nothing.
 */
async function policyOfHardLink(store: StoreFolder, relativePath: string, linkGroupId: string | null): Promise<DocumentPolicy | null> {
  let absolutePath: string;
  let bytes: Buffer;
  let hasOtherNames: boolean;
  try {
    absolutePath = await resolveInside(store.basePath, relativePath, { realpath: true });
    const stat = await fs.stat(absolutePath);
    hasOtherNames = stat.nlink > 1 || linkGroupId !== null;
    if (!stat.isFile() || (!hasOtherNames && detectNativeText(relativePath) === null)) return null;
    // A cloud placeholder is not downloaded for this, unless it has another name.
    if (!hasOtherNames && isEvictedCloudPlaceholder(stat)) return null;
    if (!(await mayHaveFrontmatter(absolutePath))) return null;
    bytes = await fs.readFile(absolutePath);
    if (!textCloses(bytes.toString('utf-8'))) return null;
  } catch (error) {
    return policyOfUnreadFile(store, relativePath, error);
  }
  const named = (linkGroupId !== null && hasMarkdownName(await getRepositories().docMountFileLinks.findByLinkGroupId(linkGroupId)))
    || (hasOtherNames && (await markdownNameInStores(absolutePath)) !== 'no')
    || await isClosedFileRenamed(store.id, relativePath, { absolutePath, bytes, sha256: sha256OfBuffer(bytes) });
  return named ? policyInFile(store, relativePath) : null;
}

/** Whether a file starts as frontmatter does. A large recording is not read whole to learn that it does not. */
export async function mayHaveFrontmatter(absolutePath: string): Promise<boolean> {
  const file = await fs.open(absolutePath, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(16), 0, 16, 0);
    return opensWithFrontmatter(buffer.toString('utf-8', 0, bytesRead));
  } finally {
    await file.close();
  }
}

/** The policy where a look at a file failed: none when no file is there, else closed, since nothing says that it is open. */
function policyOfUnreadFile(store: StoreFolder, relativePath: string, error: unknown): DocumentPolicy | null {
  const where = { mountPointId: store.id, relativePath, error: getErrorMessage(error) };
  if (NO_FILE_CODES.has((error as NodeJS.ErrnoException).code ?? '')) {
    logger.debug('No file on disk to ask for its policy', where);
    return null;
  }
  logger.warn('A file the index does not answer for could not be read for its policy; it counts as closed to characters', where);
  return { ...CLOSED_DOCUMENT_POLICY };
}

/** What the frontmatter of the file at a path asks for, read as Markdown whatever its name. */
async function policyInFile(store: StoreFolder, relativePath: string): Promise<DocumentPolicy | null> {
  let policy: DocumentPolicy;
  try {
    const absolutePath = await resolveInside(store.basePath, relativePath, { realpath: true });
    policy = policyFor(relativePath, 'markdown', await fs.readFile(absolutePath, 'utf-8'));
  } catch (error) {
    return policyOfUnreadFile(store, relativePath, error);
  }
  logger.debug('Read the policy of a file from the file itself: its index entry is missing or older', {
    mountPointId: store.id, relativePath, characterRead: policy.characterRead, characterWrite: policy.characterWrite,
  });
  return policy;
}

/**
 * What the text of a file asks for, read as Markdown whatever its name, for one
 * whose entry has just moved and that the indexer did not read. Null when it
 * cannot be read either: a cloud placeholder is not downloaded for this.
 */
export async function policyOfMovedText(store: StoreFolder, relativePath: string): Promise<DocumentPolicy | null> {
  try {
    const absolutePath = await resolveInside(store.basePath, relativePath, { realpath: true });
    if (isEvictedCloudPlaceholder(await fs.stat(absolutePath))) return null;
    if (!(await mayHaveFrontmatter(absolutePath))) return { ...DEFAULT_DOCUMENT_POLICY };
    return policyFor(relativePath, 'markdown', await fs.readFile(absolutePath, 'utf-8'));
  } catch (error) {
    logger.debug('The text of a moved file could not be read for its policy', { mountPointId: store.id, relativePath, error: getErrorMessage(error) });
    return null;
  }
}

/**
 * The files on disk in a folder that have no index row (`hasRow`) and
 * are closed to characters in some way. Symbolic links are not entered, as a
 * scan does not enter them. A folder that is there and cannot be listed counts
 * as such a file itself: nothing says what is in it.
 */
export async function protectedUnindexedFilesUnder(
  store: StoreFolder,
  folder: string,
  hasRow: (relativePath: string) => boolean,
): Promise<string[]> {
  if (store.mountType === 'database' || !store.basePath) return [];
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(await resolveInside(store.basePath, dir, { realpath: true }), { withFileTypes: true });
    } catch (error) {
      if (policyOfUnreadFile(store, dir, error)) found.push(dir);
      return;
    }
    for (const entry of entries) {
      const child = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) await walk(child);
      if (!entry.isFile() || hasRow(child)) continue;
      const policy = await policyOfUnindexedFile(store, child);
      if (policy && !(policy.characterRead && policy.characterWrite)) found.push(child);
    }
  };
  await walk(folder);
  return found;
}
