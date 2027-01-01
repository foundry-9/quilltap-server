/**
 * Under which path a document is open. A chat has one `chat_documents` row for
 * one document, and a path can be written in many ways: `Notes/plan.md`,
 * `notes/plan.md` and `./Notes/plan.md` are one file in a database store, and each
 * had a row and a pane of its own (L188). So a row holds the store's own spelling
 * ({@link recordedPathOf}), and every door that opens a document opens it through
 * {@link openDocumentRow}, which takes no other path.
 *
 * @module lib/documents/core/recorded-path
 */

import { logger } from '@/lib/logger';
import { canonicaliseDocEditPath, PathResolutionError, type ResolvedPath } from '@/lib/doc-edit';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getErrorMessage } from '@/lib/error-utils';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import { storedFolderSpelling } from '@/lib/mount-index/folder-paths';
import { diskPathOf } from '@/lib/mount-index/indexed-place';
import { foldDiskPath } from '@/lib/mount-index/same-disk-file';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { diskAreaOf, giveRowPlace, isFileAt, projectIdOfChat, sameStoreMatcher } from './move';
import { statDocument, uploadedFileAt } from './read';

/** A path as {@link recordedPathOf} answers it. Nothing else makes one. */
export type RecordedPath = string & { readonly __recordedPath: true };

/**
 * The path a document is recorded as open under: the store's own spelling of the
 * path it was named by. In a database store that is the file's entry, or for a
 * document that is yet to be made the folders it will be in, as the store has them,
 * and its name as given. On disk it is
 * the disk's spelling where that differs in letter case or Unicode form only, and
 * an upload the store keeps in the database has its entry's. Anything else, a path
 * with nothing at it yet included, is the path in its canonical form.
 *
 * A path through a symbolic link, a linked folder's or the file's own, stays the
 * path that was opened (S9.P20 changes that, here).
 *
 * @throws the index's read error: a guess would be another document's row
 */
export async function recordedPathOf(resolved: ResolvedPath): Promise<RecordedPath> {
  const { mountPointId, mountType, relativePath } = resolved;
  let recorded = relativePath;
  if (mountType === 'database' && mountPointId) {
    const entry = await withStrictRepositoryFailures(
      () => getRepositories().docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
    recorded = entry?.relativePath ?? await storedFolderSpelling(mountPointId, relativePath);
  } else {
    const isRespelling = (spelling: string | undefined): spelling is string =>
      spelling !== undefined && foldDiskPath(spelling) === foldDiskPath(relativePath);
    // Nothing on disk shows such an upload, so the disk has no spelling of its name.
    const upload = mountPointId && (await statDocument(resolved)) === null ? await uploadedFileAt(resolved) : null;
    if (isRespelling(upload?.relativePath)) recorded = upload.relativePath;
    else if (resolved.entryPath === undefined && isRespelling(resolved.diskRelativePath)) recorded = resolved.diskRelativePath;
  }
  if (recorded !== relativePath) {
    logger.debug('A document is recorded under the spelling its store has', { mountPointId, asked: relativePath, recorded });
  }
  return recorded as RecordedPath;
}

/** A path as typed, in its canonical form; one that has none is left as it is, and names no document. */
export function canonicalOrTyped(typed: string): string {
  try {
    return canonicaliseDocEditPath(typed);
  } catch (error) {
    if (!(error instanceof PathResolutionError)) throw error;
    return typed;
  }
}

/** The store two paths are in, or the project whose legacy directory they are in. */
interface PathsPlace {
  mountPointId?: string | null;
  projectId?: string | null;
}

/** The folder on disk of a place, or null for a database store's. */
const areaOfPlace = ({ mountPointId, projectId }: PathsPlace, repos: RepositoryContainer) =>
  diskAreaOf({ mountPointId }, projectId ? { projectId } : undefined, repos);

/**
 * Whether two paths of one place are two spellings of one document. A database
 * store folds the letters A to Z, as its index does (`sameStorePath`), and so does a
 * folder store that is out of sight, whose disk is not asked. On disk the
 * disk decides: `notes.md` and `Notes.md` are one file on one machine and two on
 * another. Two paths that differ in more than spelling answer no, though a symbolic
 * link may lead from one to the other. A path that cannot be looked at is not
 * taken for the other one's.
 */
export async function spellOneDocument(
  place: PathsPlace,
  onePath: string,
  otherPath: string,
  repos: RepositoryContainer = getRepositories(),
): Promise<boolean> {
  return maySpellOneDocument(onePath, otherPath) && oneDocumentIn(await areaOfPlace(place, repos), onePath, otherPath);
}

/**
 * Whether two paths differ in spelling at most: the cheap question before {@link spellOneDocument}.
 * Whether that makes them one document is for their store to say.
 */
export const maySpellOneDocument = (onePath: string, otherPath: string): boolean =>
  foldDiskPath(canonicalOrTyped(onePath)) === foldDiskPath(canonicalOrTyped(otherPath));

/** {@link spellOneDocument} for two paths that differ in spelling at most, where the folder they are in is known. */
async function oneDocumentIn(area: Awaited<ReturnType<typeof diskAreaOf>>, onePath: string, otherPath: string): Promise<boolean> {
  const [one, other] = [canonicalOrTyped(onePath), canonicalOrTyped(otherPath)];
  if (one === other) return true;
  if (!area) return sameStorePath(one, other);
  try {
    if ((await diskPathOf(area, one)) === (await diskPathOf(area, other))) return true;
    // With nothing on disk at either, it is for the index to say: an upload, or a file that has gone.
    return sameStorePath(one, other) && !(await isFileAt(area, one)) && !(await isFileAt(area, other));
  } catch (error) {
    logger.debug('Two spellings of a path could not be compared on disk; they count as two documents', {
      basePath: area.basePath, one, other, error: getErrorMessage(error),
    });
    return false;
  }
}

/** One at a time in each chat: an older row is moved and the open finds it, or two opens at once would each do half. */
const inChat = createKeyedLock('chat-documents.open-row');

/** A document to open in a chat. */
export interface DocumentToOpen {
  filePath: RecordedPath;
  scope: ChatDocument['scope'];
  /** What the row records as its store (`recordedMountPoint`). */
  mountPoint: string | null;
  /** The store the path resolved into, whatever the scope; absent in a project's legacy directory. */
  mountPointId?: string | null;
  displayTitle?: string | null;
}

/**
 * Open a document in a chat (or under the standalone sentinel). The one door to
 * `chatDocuments.openDocument`.
 *
 * A row the chat has for the document under another spelling, as versions before
 * 5.1 recorded the path that was typed, is given the recorded path first, so that
 * the open finds it: its id is the one its tab holds. So is one that names its store
 * by name. Of several, an open one stays, and one that a rename has taken along
 * meanwhile stays where the rename put it ({@link giveRowPlace}). Rows of other chats, of another scope, and behind a
 * symbolic link stay as they are.
 *
 * In the job child the writes are buffered, and this answers nothing. The parent
 * asks again where each row is when it applies them.
 *
 * @throws a failed read or write of the rows; nothing is opened beside a row that could not be seen
 */
export async function openDocumentRow(
  chatId: string,
  { mountPointId, ...document }: DocumentToOpen,
  repos: RepositoryContainer = getRepositories(),
): Promise<ChatDocument> {
  const { filePath, scope, mountPoint } = document;
  return inChat(chatId, async () => {
    await withStrictRepositoryFailures(async () => {
      const respelled = (await repos.chatDocuments.findByChatId(chatId)).filter((row) => row.scope === scope
        && (row.filePath !== filePath || (row.mountPoint || null) !== (mountPoint || null)) && maySpellOneDocument(row.filePath, filePath));
      if (respelled.length === 0) return;
      const sameStore = sameStoreMatcher({ scope, mountPoint, mountPointId }, repos);
      const area = await areaOfPlace({ mountPointId, projectId: mountPointId ? null : await projectIdOfChat(chatId, repos) }, repos);
      let moved = 0;
      for (const row of respelled) {
        if (!(await sameStore(row)) || !(await oneDocumentIn(area, row.filePath, filePath))) continue;
        if (await giveRowPlace(row, { filePath, mountPoint }, repos)) moved++;
      }
      logger.debug('Looked at the rows a chat has for a document under other spellings', {
        chatId, scope, mountPointId, filePath, found: respelled.length, moved,
      });
    });
    return repos.chatDocuments.openDocument(chatId, document);
  });
}
