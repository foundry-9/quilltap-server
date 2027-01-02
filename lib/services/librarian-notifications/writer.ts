/**
 * Writer for Document Mode chat notifications (the Librarian).
 *
 * When a document is opened in Document Mode or saved from the editor, this
 * helper injects a synthetic ASSISTANT-role chat message announcing the event
 * on behalf of the Librarian. Characters see the announcement in their recent
 * history and know the document is available (and who opened it), without the
 * user losing their turn to the LLM.
 *
 * Kinds of announcements:
 *   - 'opened-by-user'       → user-initiated Document Mode open
 *   - 'opened-by-character'  → character-initiated via the `doc_open_document` tool
 *   - 'saved'                → user autosave/manual-save from the editor (includes unified diff)
 *   - 'renamed'              → user-initiated rename via the Document Mode title input
 *   - 'deleted'              → file removed (user Delete button, or character `doc_delete_file` tool)
 *   - 'folder-created'       → character `doc_create_folder` tool
 *   - 'folder-deleted'       → character `doc_delete_folder` tool
 *   - 'created-by-*'         → a `doc_write_file` that brought a new file into being (reports its contents)
 *   - 'edited-by-*'          → an in-place content edit (`doc_write_file` overwrite, `doc_str_replace`,
 *                              `doc_insert_text`, `doc_update_frontmatter`, `doc_update_heading`) — includes a diff
 *   - 'edit-refused'         → an edit announced earlier in a background turn that was not saved, because the
 *                              document had changed by the time the turn's writes were applied, or a new
 *                              file's path had been taken; also a move not made, and the note that none of
 *                              a turn's document changes were saved
 *   - 'moved-by-*'           → `doc_move_file` / `doc_move_folder` (move or rename)
 *   - 'copied-by-*'          → `doc_copy_file` (cross-store copy)
 *   - 'blob-written-by-*'    → `doc_write_blob` (a binary asset filed)
 *   The `-by-*` suffix is `-by-user` or `-by-character`, per the acting origin.
 *
 * Errors never propagate — document operations must never fail because an
 * announcement couldn't be written.
 */

import { narrowRowNamingDisguisedVault } from '@/lib/disguises/vault-privacy';
import { randomUUID } from 'node:crypto';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { formatScopedUri, formatDocStoreUri } from '@/lib/doc-edit/qtap-uri';
import { policyFor } from '@/lib/doc-edit/document-policy';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { matchStoreRef } from '@/lib/mount-index/store-ref';
import type { MessageEvent } from '@/lib/schemas/types';
import { noteClosedFileText, whileWritingLines } from '@/lib/process/closed-file-text';
import { SAVE_NOTE_KIND } from './save-note';
import { vaultNoteAudience } from './vault-audience';

// ---------------------------------------------------------------------------
// Suppression for character_read:false documents.
//
// A document hidden from characters (`character_read: false`) must never be the
// subject of a Librarian announcement — the announcements are chat messages
// characters see, so even a "saved"/"renamed"/"deleted" note would leak the
// hidden document's existence (and, for writes, its contents) to them. Only the
// operator can touch such a document in the first place (characters are blocked
// by the doc_ gates), so this is the matching gate on the announcement side.
//
// Two helpers because the source of truth differs by timing:
//   - writes derive it from the content just written (the link's persisted
//     policy may lag behind the async reindex, and a brand-new hidden file has
//     no link row yet);
//   - moves / copies / deletes / opens / renames derive it from the already-
//     indexed link row (capture it BEFORE a destructive op, while the link
//     still exists).
// ---------------------------------------------------------------------------

/**
 * True when a document's own frontmatter, or the folder it is in, hides it from
 * characters. Pure. Pass every path that leads to it: the one as typed and, in a
 * folder-backed store, the one it has on disk (`ResolvedPath.diskRelativePath`).
 * A linked folder leads into `Disguises/` from a path that does not say so.
 */
export function contentHiddenFromCharacters(content: string, ...relativePaths: Array<string | null | undefined>): boolean {
  return [relativePaths[0], ...relativePaths.slice(1).filter(Boolean)]
    .some((relativePath) => !policyFor(relativePath, 'markdown', content).characterRead);
}

// Kept here for the callers that announce; the check itself is below the services.
export { documentHiddenFromCharacters } from '@/lib/mount-index/hidden-from-characters';

export type LibrarianOpenKind =
  | { kind: 'opened-by-user' }
  | { kind: 'opened-by-character'; characterName: string };

/**
 * Who initiated a destructive or structural change.
 * Shared by delete / folder-create / folder-delete announcements.
 */
export type LibrarianActorOrigin =
  | { kind: 'by-user' }
  | { kind: 'by-character'; characterName: string };

/**
 * The open announcement predates {@link LibrarianActorOrigin} and keeps its
 * own `opened-by-*` kinds; this is the one place the two vocabularies meet.
 */
export function toLibrarianOpenKind(origin: LibrarianActorOrigin): LibrarianOpenKind {
  return origin.kind === 'by-character'
    ? { kind: 'opened-by-character', characterName: origin.characterName }
    : { kind: 'opened-by-user' };
}

export interface LibrarianOpenAnnouncement {
  chatId: string;
  displayTitle: string;
  filePath: string;
  scope: 'project' | 'document_store' | 'general';
  mountPoint?: string | null;
  isNew: boolean;
  origin: LibrarianOpenKind;
  /** When true, suppress the announcement (the document is character_read:false). */
  hiddenFromCharacters?: boolean;
}

export interface LibrarianDeleteAnnouncement {
  chatId: string;
  displayTitle: string;
  filePath: string;
  scope: 'project' | 'document_store' | 'general';
  mountPoint?: string | null;
  origin: LibrarianActorOrigin;
  /** When true, suppress the announcement (the document is character_read:false). */
  hiddenFromCharacters?: boolean;
}

export interface LibrarianFolderCreatedAnnouncement {
  chatId: string;
  folderPath: string;
  scope: 'project' | 'document_store' | 'general';
  mountPoint?: string | null;
  origin: LibrarianActorOrigin;
  /** Suppress the announcement: the folder is in `Disguises/`, by its path or by where that leads. */
  hiddenFromCharacters: boolean;
}

export interface LibrarianFolderDeletedAnnouncement {
  chatId: string;
  folderPath: string;
  scope: 'project' | 'document_store' | 'general';
  mountPoint?: string | null;
  origin: LibrarianActorOrigin;
  /** Suppress the announcement: the folder is in `Disguises/`, by its path or by where that leads. */
  hiddenFromCharacters: boolean;
}

export interface LibrarianSaveAnnouncement {
  chatId: string;
  /** Pre-formatted diff content (from formatAutosaveNotification) — caller owns the diff */
  diffContent: string;
  /** Where the document is. The note does not print it; it decides who is told. */
  scope: 'project' | 'document_store' | 'general';
  mountPoint?: string | null;
  /**
   * Whether the document is closed to embedding (`isTextOfClosedFile`), as it was before
   * the save or as it is now: the diff quotes both. The note is then marked. Required, so
   * that whoever posts a diff has to ask.
   */
  quotesClosedFile: boolean;
  /** When true, suppress the announcement (the document is character_read:false). */
  hiddenFromCharacters?: boolean;
}

export interface LibrarianRenameAnnouncement {
  chatId: string;
  oldDisplayTitle: string;
  newDisplayTitle: string;
  oldFilePath: string;
  newFilePath: string;
  scope: 'project' | 'document_store' | 'general';
  mountPoint?: string | null;
  /** When true, suppress the announcement (the document is character_read:false). */
  hiddenFromCharacters?: boolean;
}

/**
 * Announcement that the user has pinned a Scriptorium document-store file
 * to the chat for the LLM to consult. The doc_mount_files row id rides on
 * the synthetic message's `attachments` so the existing assistant-attachment
 * walker surfaces the bytes to the next character turn — text excerpts go
 * through fallback, images go to vision providers natively.
 *
 * For images, an optional `description` is woven into the announcement body
 * so non-vision providers (which would otherwise see only the announcement
 * sentence and silently drop the bytes) still know what was placed before
 * them. The description is generated from the image once at attach time and
 * cached on `doc_mount_blobs.description`.
 */
export interface LibrarianAttachAnnouncement {
  chatId: string;
  displayTitle: string;
  filePath: string;
  mountPoint?: string | null;
  /**
   * `doc_mount_file_links.id` of the attached file — the same id placed on
   * the announcement message's `attachments` array, and the id LLMs are
   * invited to pass to `keep_image` / `show_image`. (The field was named
   * `mountFileId` historically but the route resolves via
   * `findByMountPointAndPath`, which returns a link row.)
   */
  mountFileId: string;
  /** MIME type (storedMimeType from the blob row) */
  mimeType: string;
  /**
   * Description body to include after the lead sentence. For images in a
   * `photos/` folder this is built from the kept-image markdown
   * (generation prompt + scene state + caption); for other mount files
   * it's the cached / freshly-generated vision-LLM description. Empty
   * when neither source has anything to say.
   */
  description?: string;
}

/**
 * Single canonical qtap:// URI for a Librarian-announced document, built from
 * the scope/mountPoint/path the announcement already carries — replacing the
 * old three-part `path/scope/mount_point` detail string.
 *
 * An announcement is read by everyone in the chat, so it never prints
 * `qtap://self/…`: `self` means the vault of whoever follows it, and another
 * character following one character's `self` address opens their own file
 * with no error (bug 256). Callers pass the resolved store's name
 * (`publishedMountPoint`); a `self` or missing store that still arrives (an
 * old `chat_documents` row) is printed as a bare path, which names no store
 * and so cannot open the wrong one.
 */
function librarianUri(
  scope: 'project' | 'document_store' | 'general',
  mountPoint: string | null | undefined,
  path: string,
): string {
  if (scope === 'project' || scope === 'general') return formatScopedUri(scope, path);
  if (!mountPoint || mountPoint.toLowerCase() === 'self') {
    logger.debug('[LibrarianNotification] No store name for an announced path; printing the bare path', {
      context: 'librarian-notifications',
      mountPoint: mountPoint ?? null,
      path,
    });
    return `path "${path}" in a character's vault`;
  }
  return formatDocStoreUri({ mountPointName: mountPoint, mountPointId: '', path });
}

function scopeLabel(scope: 'project' | 'document_store' | 'general', mountPoint?: string | null): string {
  if (scope === 'document_store' && mountPoint?.toLowerCase() === 'self') return "a character's vault";
  if (scope === 'document_store' && mountPoint) {
    return `the document store "${mountPoint}"`;
  }
  if (scope === 'project') {
    return 'the project library';
  }
  return 'the general library';
}

function requesterLabel(origin: LibrarianOpenKind): string {
  return origin.kind === 'opened-by-user'
    ? "the user's request"
    : `${origin.characterName}'s request`;
}

function actorLabel(origin: LibrarianActorOrigin): string {
  return origin.kind === 'by-user'
    ? "the user's instruction"
    : `${origin.characterName}'s instruction`;
}

export function buildOpenContent(params: LibrarianOpenAnnouncement): string {
  const { displayTitle, filePath, scope, mountPoint, isNew, origin } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = requesterLabel(origin);
  const pathDetails = librarianUri(scope, mountPoint, filePath);

  if (isNew) {
    return `The Librarian has laid out a fresh, blank page titled "${displayTitle}" upon the table at ${who}. You may use doc_read_file and the other doc_* editing tools to read or amend it (${pathDetails}).`;
  }
  return `The Librarian has set out "${displayTitle}" from ${where} at ${who}. You may use doc_read_file and the other doc_* editing tools to consult or revise it (${pathDetails}).`;
}

export function buildOpenOpaqueContent(params: LibrarianOpenAnnouncement): string {
  const { displayTitle, filePath, scope, mountPoint, isNew, origin } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = origin.kind === 'opened-by-user' ? "the user's request" : `${origin.characterName}'s request`;
  const pathDetails = librarianUri(scope, mountPoint, filePath);

  if (isNew) {
    return `Document created: "${displayTitle}" — opened blank at ${who}. Use doc_read_file and the other doc_* editing tools to read or amend it (${pathDetails}).`;
  }
  return `Document opened: "${displayTitle}" from ${where} at ${who}. Use doc_read_file and the other doc_* editing tools to consult or revise it (${pathDetails}).`;
}

export function buildRenameContent(params: LibrarianRenameAnnouncement): string {
  const { oldDisplayTitle, newDisplayTitle, oldFilePath, newFilePath, scope, mountPoint } = params;
  const where = scopeLabel(scope, mountPoint);
  const pathDetails = `was ${librarianUri(scope, mountPoint, oldFilePath)}, now ${librarianUri(scope, mountPoint, newFilePath)}`;
  return `The Librarian has rechristened the volume formerly catalogued as "${oldDisplayTitle}" in ${where} — it now answers to "${newDisplayTitle}", and the card in the catalogue has been amended to suit. Subsequent references should use the new name (${pathDetails}).`;
}

export function buildRenameOpaqueContent(params: LibrarianRenameAnnouncement): string {
  const { oldDisplayTitle, newDisplayTitle, oldFilePath, newFilePath, scope, mountPoint } = params;
  const where = scopeLabel(scope, mountPoint);
  const pathDetails = `was ${librarianUri(scope, mountPoint, oldFilePath)}, now ${librarianUri(scope, mountPoint, newFilePath)}`;
  return `Document renamed in ${where}: "${oldDisplayTitle}" → "${newDisplayTitle}". Subsequent references should use the new name (${pathDetails}).`;
}

export function buildSaveContent(diffContent: string): string {
  // diffContent is the pre-formatted "I've made changes to …\n```diff…```" from formatAutosaveNotification.
  // Strip the leading "I've made changes to" phrasing and re-attribute to the Librarian so the LLM
  // doesn't think the user spoke a turn.
  const rephrased = diffContent.replace(/^I've made changes to (".+?"):/, 'The Librarian has filed the following alterations to $1:');
  if (rephrased === diffContent) {
    // Fallback in case the prefix didn't match — prepend Librarian framing.
    return `The Librarian has filed the following alterations:\n\n${diffContent}`;
  }
  return rephrased;
}

export function buildSaveOpaqueContent(diffContent: string): string {
  const rephrased = diffContent.replace(/^I've made changes to (".+?"):/, 'The following changes were filed to $1:');
  if (rephrased === diffContent) {
    return `The following changes were filed:\n\n${diffContent}`;
  }
  return rephrased;
}

/**
 * An announcement prints a store by the name it carries now. Callers hand over
 * whatever reference they hold — a `chat_documents` row records the store's
 * id, a client may echo a name the store has since given up — and this turns
 * it into the current name (`matchStoreRef`) before the text is built. A
 * reference that names no store (`self` in an old row, a store since deleted)
 * is left as it is, for `librarianUri` to print as it always has. Never
 * throws: an announcement must not fail over a label.
 */
async function withAnnouncedStore<T extends { mountPoint?: string | null }>(params: T): Promise<T> {
  const ref = params.mountPoint;
  if (!ref || ref.toLowerCase() === 'self') return params;
  try {
    const stores = await getRepositories().docMountPoints.findAll();
    const hit = matchStoreRef(ref, stores);
    if (!hit || hit.store.name === ref) return params;
    logger.debug('[LibrarianNotification] Announcing a store by its current name', {
      context: 'librarian-notifications',
      reference: ref,
      mountPointId: hit.store.id,
      matchedBy: hit.via,
    });
    return { ...params, mountPoint: hit.store.name };
  } catch (error) {
    logger.debug('[LibrarianNotification] Store name lookup failed; announcing the reference as given', {
      context: 'librarian-notifications',
      error: getErrorMessage(error),
    });
    return params;
  }
}

/** The store an announcement is about; only the document-store scope names one (#403). */
function storesOf(params: { scope?: 'project' | 'document_store' | 'general'; mountPoint?: string | null }): Array<string | null | undefined> {
  return params.scope === undefined || params.scope === 'document_store' ? [params.mountPoint] : [];
}

/**
 * The one post. `aboutStores` are the stores the note is about, by name or id: a
 * note about a character's vault goes only to those who can read it
 * (`vaultNoteAudience`, #1588). Required, so that a new note has to say: `[]` is
 * for one that names no document, or that shows the room a file on purpose.
 */
async function postLibrarianMessage(
  chatId: string,
  content: string,
  opaqueContent: string | null,
  kindLabel: string,
  attachments: string[] = [],
  targetParticipantIds: string[] | null = null,
  summaryAnchor: { compactionGeneration: number } | null = null,
  aboutStores: ReadonlyArray<string | null | undefined>,
): Promise<MessageEvent | null> {
  try {
    const repos = getRepositories();

    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return null;
    }

    const vault = await vaultNoteAudience(chat, aboutStores);
    if (vault && !vault.openToRoom) {
      targetParticipantIds = vault.targets;
    } else {
      // A row that names a disguised wearer's own vault goes only to those who know.
      // One about a vault open to the room names every seat: with no targets it
      // would read as a note from before 5.1 (`isUnmarkedVaultNote`).
      const narrowed = await narrowRowNamingDisguisedVault(chat, `${content}\n${opaqueContent ?? ''}`, targetParticipantIds);
      targetParticipantIds = narrowed ?? vault?.targets ?? targetParticipantIds;
    }

    const messageId = randomUUID();
    const now = new Date().toISOString();

    const message: MessageEvent = {
      type: 'message',
      id: messageId,
      role: 'ASSISTANT',
      content,
      opaqueContent,
      attachments,
      createdAt: now,
      participantId: null,
      systemSender: 'librarian',
      systemKind: kindLabel,
      targetParticipantIds: targetParticipantIds && targetParticipantIds.length > 0 ? targetParticipantIds : null,
      summaryAnchor: summaryAnchor ?? null,
    };

    await repos.chats.addMessage(chatId, message);

    logger.info('[LibrarianNotification] Announcement posted', {
      context: 'librarian-notifications',
      chatId,
      messageId,
      kindLabel,
      attachmentCount: attachments.length,
      targetParticipantIds,
    });

    return message;
  } catch (error) {
    logger.error('[LibrarianNotification] Failed to post announcement', {
      context: 'librarian-notifications',
      chatId,
      kindLabel,
      error: getErrorMessage(error),
    }, error as Error);
    return null;
  }
}

export async function postLibrarianOpenAnnouncement(
  given: LibrarianOpenAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters) return null;
  const content = buildOpenContent(params);
  const opaqueContent = buildOpenOpaqueContent(params);
  const kindLabel = params.origin.kind;
  return postLibrarianMessage(params.chatId, content, opaqueContent, kindLabel, [], null, null, storesOf(params));
}

export async function postLibrarianSaveAnnouncement(
  params: LibrarianSaveAnnouncement,
): Promise<MessageEvent | null> {
  if (params.hiddenFromCharacters) return null;
  if (!params.diffContent || !params.diffContent.trim()) {
    return null;
  }
  const content = buildSaveContent(params.diffContent);
  const opaqueContent = buildSaveOpaqueContent(params.diffContent);
  logger.debug('[LibrarianNotification] Posting the note of a save', {
    context: 'librarian-notifications', chatId: params.chatId, marked: params.quotesClosedFile,
  });
  // A scope of its own: the mark is for this one line.
  return whileWritingLines(() => {
    if (params.quotesClosedFile) noteClosedFileText();
    return postLibrarianMessage(params.chatId, content, opaqueContent, SAVE_NOTE_KIND, [], null, null, storesOf(params));
  });
}

export async function postLibrarianRenameAnnouncement(
  given: LibrarianRenameAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters) return null;
  const content = buildRenameContent(params);
  const opaqueContent = buildRenameOpaqueContent(params);
  return postLibrarianMessage(params.chatId, content, opaqueContent, 'renamed', [], null, null, storesOf(params));
}

export function buildDeleteContent(params: LibrarianDeleteAnnouncement): string {
  const { displayTitle, filePath, scope, mountPoint, origin } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = actorLabel(origin);
  const pathDetails = librarianUri(scope, mountPoint, filePath);
  return `The Librarian has removed "${displayTitle}" from ${where} at ${who}. The volume is gone from the shelves, and its card struck from the catalogue (${pathDetails}).`;
}

export function buildDeleteOpaqueContent(params: LibrarianDeleteAnnouncement): string {
  const { displayTitle, filePath, scope, mountPoint, origin } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = origin.kind === 'by-user' ? "the user's instruction" : `${origin.characterName}'s instruction`;
  const pathDetails = librarianUri(scope, mountPoint, filePath);
  return `Document removed: "${displayTitle}" from ${where} at ${who} (${pathDetails}).`;
}

export function buildFolderCreatedContent(params: LibrarianFolderCreatedAnnouncement): string {
  const { folderPath, scope, mountPoint, origin } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = actorLabel(origin);
  const pathDetails = librarianUri(scope, mountPoint, folderPath);
  return `The Librarian has set aside a fresh shelf for "${folderPath}" in ${where} at ${who} — a new folder, presently empty, awaiting its tenants (${pathDetails}).`;
}

export function buildFolderCreatedOpaqueContent(params: LibrarianFolderCreatedAnnouncement): string {
  const { folderPath, scope, mountPoint, origin } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = origin.kind === 'by-user' ? "the user's instruction" : `${origin.characterName}'s instruction`;
  const pathDetails = librarianUri(scope, mountPoint, folderPath);
  return `Folder created: "${folderPath}" in ${where} at ${who} — currently empty (${pathDetails}).`;
}

export function buildFolderDeletedContent(params: LibrarianFolderDeletedAnnouncement): string {
  const { folderPath, scope, mountPoint, origin } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = actorLabel(origin);
  const pathDetails = librarianUri(scope, mountPoint, folderPath);
  return `The Librarian has dismantled the empty shelf at "${folderPath}" in ${where} at ${who}. The folder has been cleared from the catalogue (${pathDetails}).`;
}

export function buildFolderDeletedOpaqueContent(params: LibrarianFolderDeletedAnnouncement): string {
  const { folderPath, scope, mountPoint, origin } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = origin.kind === 'by-user' ? "the user's instruction" : `${origin.characterName}'s instruction`;
  const pathDetails = librarianUri(scope, mountPoint, folderPath);
  return `Folder removed: "${folderPath}" in ${where} at ${who} (${pathDetails}).`;
}

export async function postLibrarianDeleteAnnouncement(
  given: LibrarianDeleteAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters) return null;
  const content = buildDeleteContent(params);
  const opaqueContent = buildDeleteOpaqueContent(params);
  const kindLabel = params.origin.kind === 'by-user' ? 'deleted-by-user' : 'deleted-by-character';
  return postLibrarianMessage(params.chatId, content, opaqueContent, kindLabel, [], null, null, storesOf(params));
}

export async function postLibrarianFolderCreatedAnnouncement(
  given: LibrarianFolderCreatedAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters || isUnderDisguisesFolder(params.folderPath)) return null;
  const content = buildFolderCreatedContent(params);
  const opaqueContent = buildFolderCreatedOpaqueContent(params);
  const kindLabel = params.origin.kind === 'by-user' ? 'folder-created-by-user' : 'folder-created-by-character';
  return postLibrarianMessage(params.chatId, content, opaqueContent, kindLabel, [], null, null, storesOf(params));
}

function isImageMime(mime: string): boolean {
  return mime.toLowerCase().startsWith('image/');
}

/**
 * Trailer that names the link id and tells the LLM what it can do with it.
 * Mirrors the upload announcement (`buildUploadContent`) so characters can
 * call `keep_image` or `show_image` on a Librarian-attached photo just as
 * they would on a user-uploaded one.
 */
function attachIdHint(linkId: string, isImage: boolean): string {
  if (!isImage) {
    return `Catalogue handle: \`${linkId}\`.`;
  }
  return `The illustration is catalogued under uuid \`${linkId}\` — call describe_image with it to be told what it depicts, file it in your own album with keep_image, or hold it up to the room again later with show_image.`;
}

export function buildAttachContent(params: LibrarianAttachAnnouncement): string {
  const { displayTitle, filePath, mountPoint, mimeType, description, mountFileId } = params;
  const where = mountPoint ? `the document store "${mountPoint}"` : 'the document store';
  const pathDetails = librarianUri('document_store', mountPoint, filePath);
  const isImage = isImageMime(mimeType);
  const kindPhrase = isImage
    ? `the illustration "${displayTitle}"`
    : `the volume "${displayTitle}"`;
  const lead = `The user has bid the Librarian set ${kindPhrase} from ${where} upon the table for your perusal — please consult it as part of your reply (${pathDetails}).`;
  const handle = attachIdHint(mountFileId, isImage);
  // Splice the description into the announcement body for the benefit of
  // non-vision providers that would otherwise see only the lead sentence.
  // Vision providers see both the description text *and* the image bytes.
  const trimmed = description?.trim();
  if (trimmed) {
    return `${lead}\n\n${handle}\n\nThe Librarian's catalogue describes the illustration thus:\n\n${trimmed}`;
  }
  return `${lead}\n\n${handle}`;
}

export function buildAttachOpaqueContent(params: LibrarianAttachAnnouncement): string {
  const { displayTitle, filePath, mountPoint, mimeType, description, mountFileId } = params;
  const where = mountPoint ? `the document store "${mountPoint}"` : 'the document store';
  const pathDetails = librarianUri('document_store', mountPoint, filePath);
  const isImage = isImageMime(mimeType);
  const kindPhrase = isImage
    ? `Image attached: "${displayTitle}"`
    : `Document attached: "${displayTitle}"`;
  const lead = `${kindPhrase} from ${where} — the user has placed it before you for your reply (${pathDetails}).`;
  const handle = attachIdHint(mountFileId, isImage);
  const trimmed = description?.trim();
  if (trimmed) {
    return `${lead}\n\n${handle}\n\nDescription:\n\n${trimmed}`;
  }
  return `${lead}\n\n${handle}`;
}

export async function postLibrarianAttachAnnouncement(
  given: LibrarianAttachAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  const content = buildAttachContent(params);
  const opaqueContent = buildAttachOpaqueContent(params);
  return postLibrarianMessage(params.chatId, content, opaqueContent, 'attached', [params.mountFileId], null, null, []);
}

export async function postLibrarianFolderDeletedAnnouncement(
  given: LibrarianFolderDeletedAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters || isUnderDisguisesFolder(params.folderPath)) return null;
  const content = buildFolderDeletedContent(params);
  const opaqueContent = buildFolderDeletedOpaqueContent(params);
  const kindLabel = params.origin.kind === 'by-user' ? 'folder-deleted-by-user' : 'folder-deleted-by-character';
  return postLibrarianMessage(params.chatId, content, opaqueContent, kindLabel, [], null, null, storesOf(params));
}

// ---------------------------------------------------------------------------
// Character-initiated content writes, moves, copies, and blob uploads.
//
// These mirror the Document-Mode (user) announcements for the change-effecting
// `doc_*` tools that previously ran silently. Each carries the acting origin
// (character or user/operator) and the canonical qtap:// URI the handler has
// already computed. Edits embed a unified diff; creations report the new
// contents; both are capped so a large change can't blow the LLM context
// budget when the announcement rides into history.
// ---------------------------------------------------------------------------

/** Soft caps for an embedded diff / new-file body in an announcement. */
const ANNOUNCEMENT_MAX_LINES = 150;
const ANNOUNCEMENT_MAX_CHARS = 6000;

/**
 * Cap a diff or new-file body so a large change doesn't bloat the chat history
 * (and thus the LLM context). When trimmed, append a notice naming roughly how
 * much was elided and where to read the document in full.
 */
function truncateForAnnouncement(text: string, uri: string): string {
  const lines = text.split('\n');
  let kept = text;
  let truncated = false;
  if (lines.length > ANNOUNCEMENT_MAX_LINES) {
    kept = lines.slice(0, ANNOUNCEMENT_MAX_LINES).join('\n');
    truncated = true;
  }
  if (kept.length > ANNOUNCEMENT_MAX_CHARS) {
    kept = kept.slice(0, ANNOUNCEMENT_MAX_CHARS);
    truncated = true;
  }
  if (!truncated) return text;
  const keptLineCount = kept.split('\n').length;
  const remaining = Math.max(0, lines.length - keptLineCount);
  const moreNote = remaining > 0
    ? `${remaining} more line${remaining === 1 ? '' : 's'}`
    : 'more content';
  return `${kept}\n… [truncated — ${moreNote}; open the full document at ${uri}]`;
}

export interface LibrarianWriteAnnouncement {
  chatId: string;
  displayTitle: string;
  /** Canonical qtap:// URI for the written document (precomputed by the handler). */
  uri: string;
  scope: 'project' | 'document_store' | 'general';
  mountPoint?: string | null;
  origin: LibrarianActorOrigin;
  change:
    | { kind: 'created'; body: string }
    | { kind: 'edited'; diff: string };
  /** When true, suppress the announcement (the document is character_read:false). */
  hiddenFromCharacters?: boolean;
}

export function buildWriteContent(params: LibrarianWriteAnnouncement): string {
  const { displayTitle, uri, scope, mountPoint, origin, change } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = actorLabel(origin);
  if (change.kind === 'created') {
    const body = change.body.trim();
    if (!body) {
      return `The Librarian has set down a fresh, empty page titled "${displayTitle}" in ${where} at ${who} (${uri}).`;
    }
    const fenced = '```\n' + truncateForAnnouncement(change.body, uri) + '\n```';
    return `The Librarian has set down a new volume, "${displayTitle}", in ${where} at ${who} (${uri}). Its contents read:\n\n${fenced}`;
  }
  const fenced = '```diff\n' + truncateForAnnouncement(change.diff, uri) + '\n```';
  return `The Librarian has filed fresh alterations to "${displayTitle}" in ${where} at ${who} (${uri}):\n\n${fenced}`;
}

export function buildWriteOpaqueContent(params: LibrarianWriteAnnouncement): string {
  const { displayTitle, uri, scope, mountPoint, origin, change } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = actorLabel(origin);
  if (change.kind === 'created') {
    const body = change.body.trim();
    if (!body) {
      return `Document created (empty): "${displayTitle}" in ${where} at ${who} (${uri}).`;
    }
    const fenced = '```\n' + truncateForAnnouncement(change.body, uri) + '\n```';
    return `Document created: "${displayTitle}" in ${where} at ${who} (${uri}). Contents:\n\n${fenced}`;
  }
  const fenced = '```diff\n' + truncateForAnnouncement(change.diff, uri) + '\n```';
  return `Document edited: "${displayTitle}" in ${where} at ${who} (${uri}):\n\n${fenced}`;
}

/**
 * An edit made in a background turn that could not be saved: before the turn's
 * writes were applied, the document had been changed by someone else and the
 * edit could not be put onto the new text, or it had been deleted, renamed or
 * moved, or something else had been filed where the turn made a new document
 * (`applyDocumentWrite`, job dispatcher), or where it moved one
 * (`refuseTakenMove`, `refuseTakenFolderMove`), or the document it moved had
 * been deleted (`refuseLostMove`).
 * The turn's own `edited-by-character`, `created-by-character` or move note is
 * already in the chat, so this one takes it back.
 */
export interface LibrarianEditRefusedAnnouncement {
  chatId: string;
  displayTitle: string;
  filePath: string;
  /** The store's id or name; printed by its current name. */
  mountPoint: string;
  /**
   * Whether the document changed (the default), is no longer at its address, or
   * was a new one whose address something else had taken. `unmoved`: it was not
   * moved to `filePath`, which something else had taken. `kept`: it was a new
   * one for the old address of a document that was to be moved away, and whose
   * move was not made. `lost`: it was not moved from `filePath`, because it
   * had been deleted; it is at neither path, though another file may be. `shut`:
   * whatever was to be done to it was not, because its store takes no write now.
   */
  reason?: 'changed' | 'gone' | 'taken' | 'unmoved' | 'kept' | 'lost' | 'shut';
  /** For `unmoved`: the path the document is still at. */
  stillAt?: string;
  /** For `unmoved`: it is a folder that was not moved. */
  isFolder?: boolean;
  /** For `lost`: the path in the same store it was to be moved to. */
  movedTo?: string;
  /** For `lost`: another file is at the new path, and it stands. */
  newPathFilled?: boolean;
  /** For `lost`: an edit of it was announced too, and was not saved either. */
  editLost?: boolean;
  /**
   * The change was not announced by the Librarian but made by another kind of tool
   * (an object taken up, a gift), of which the room may have read. The correction
   * then goes to the room, whosever store it was for.
   */
  toldRoom?: boolean;
  /** When true, suppress the announcement (the document is character_read:false). */
  hiddenFromCharacters?: boolean;
}

export function buildEditRefusedContent(params: LibrarianEditRefusedAnnouncement): string {
  const { displayTitle, filePath, mountPoint } = params;
  const pathDetails = librarianUri('document_store', mountPoint, filePath);
  if (params.reason === 'shut') {
    return `The Librarian regrets to report that the change lately announced to ${params.isFolder ? 'the shelf ' : ''}"${displayTitle}" in ${scopeLabel('document_store', mountPoint)} never, in the event, took place. That wing of the library was closed in the interval, by order of the management, and no pen is admitted while the shutters are down (${pathDetails}). She speaks of that change alone: a volume struck off or carried out in the same hour may be gone all the same. Pray wait until the doors are opened again before renewing the attempt.`;
  }
  if (params.reason === 'gone') {
    return `The Librarian regrets to report that an alteration lately announced to "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} was never, in the event, bound into the volume, for the volume itself had quitted its shelf in the interval: struck from the catalogue, rechristened, or carried off to another alcove. A librarian does not conjure a departed book back into being merely to scribble in it, and so nothing has been set down at the old address (${pathDetails}). Pray discover where it has gone, if indeed it has gone anywhere at all, before attempting the change again.`;
  }
  if (params.reason === 'taken') {
    return `The Librarian regrets to report that the new volume lately announced as "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} was never, in the event, shelved. Another hand had set a volume of its own in that very place in the interval, and a librarian does not evict a sitting tenant. The book now on the shelf stands precisely as that other hand left it; pray read it before deciding whether to amend it, or choose the newcomer a different address (${pathDetails}).`;
  }
  if (params.reason === 'kept') {
    return `The Librarian regrets to report that the new volume lately announced as "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} was never, in the event, shelved. The older book in that place was to have been carried off to another address, but its removal never came to pass, and there it sits (${pathDetails}). A librarian does not pitch one volume out of the window to make room for the next; pray see the elder resettled first, or choose the newcomer a different address.`;
  }
  if (params.reason === 'unmoved') {
    const still = params.stillAt ? ` (${librarianUri('document_store', mountPoint, params.stillAt)})` : '';
    if (params.isFolder) {
      return `The Librarian regrets to report that the removal lately announced of the shelf "${displayTitle}" to a new address in ${scopeLabel('document_store', mountPoint)} (${pathDetails}) never, in the event, took place. Another shelf had been put up on that very spot in the interval, and a librarian does not evict a sitting tenant. The shelf and every book upon it remain, quite unharmed, at their former address${still}; pray choose them some less sought-after lodging.`;
    }
    return `The Librarian regrets to report that the removal lately announced of "${displayTitle}" to a new address in ${scopeLabel('document_store', mountPoint)} (${pathDetails}) never, in the event, took place. Another volume had settled upon that very spot in the interval, and a librarian does not evict a sitting tenant. The book remains, quite unharmed, at its former address${still}; pray choose it some less sought-after lodging.`;
  }
  if (params.reason === 'lost') {
    const to = params.movedTo ? ` (${librarianUri('document_store', mountPoint, params.movedTo)})` : '';
    const edit = params.editLost ? ' The alteration lately announced to the departed volume has, I fear, perished along with it.' : '';
    const after = params.newPathFilled
      ? `Another volume does stand at the new address, having been placed there on its own account; it is quite safe, and may be consulted in the ordinary way, but it is not the one that was to be carried. Should any be found at the old address (${pathDetails}), that too is a different book altogether.${edit}`
      : `It is not to be found at the new address, nor at the old one (${pathDetails}), and should any volume turn up at either, it is a different book altogether.${edit} Pray send nobody to either address in search of the departed.`;
    return `The Librarian regrets to report that the removal lately announced of "${displayTitle}" to a new address in ${scopeLabel('document_store', mountPoint)}${to} never, in the event, took place. The volume had been struck from the catalogue in the interval, and not even a librarian can carry a book which is no longer there to be carried. ${after}`;
  }
  return `The Librarian regrets to report that an alteration lately announced to "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} was never, in the event, bound into the volume. Another hand had been at work upon it in the interval, and a librarian does not scribble over fresh ink. The text on the shelf stands as that other hand left it; pray read it afresh before attempting the change again (${pathDetails}).`;
}

export function buildEditRefusedOpaqueContent(params: LibrarianEditRefusedAnnouncement): string {
  const { displayTitle, filePath, mountPoint } = params;
  const pathDetails = librarianUri('document_store', mountPoint, filePath);
  if (params.reason === 'shut') {
    return `Change not saved: the change to the ${params.isFolder ? 'folder' : 'file'} "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} announced earlier was not made, because that document store stopped taking changes in the meantime (${pathDetails}). Its owner can see the reason in the Scriptorium. This is about that change only: something deleted from the store or moved out of it in the same turn may be gone. Do not try again until the store can be changed again.`;
  }
  if (params.reason === 'gone') {
    return `Edit not saved: an edit to "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} announced earlier was not saved, because the document had been deleted, renamed or moved in the meantime. Nothing was written at the old address (${pathDetails}). Find out whether the document still exists, and where, before editing it again.`;
  }
  if (params.reason === 'taken') {
    return `File not saved: the new file "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} announced earlier was not saved, because someone else had put a file at the same path in the meantime. The file there was kept as it was. Read it before changing it, or write to a different path (${pathDetails}).`;
  }
  if (params.reason === 'kept') {
    return `File not saved: the new file "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} announced earlier was not saved, because the older file at that path was to be moved away first and that move was not made. The older file is still there and was kept as it was (${pathDetails}). Move it to a free path before writing the new file again, or write to a different path.`;
  }
  if (params.reason === 'unmoved') {
    const still = params.stillAt ? ` (${librarianUri('document_store', mountPoint, params.stillAt)})` : '';
    if (params.isFolder) {
      return `Folder not moved: the move of the folder "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} announced earlier was not made, because another folder had been made at the new path in the meantime (${pathDetails}). The folder there was kept as it was. The folder that was to be moved is still at its old path${still}, with everything in it. Move it to a different path if it still needs moving.`;
    }
    return `File not moved: the move of "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} announced earlier was not made, because another file had been put at the new path in the meantime (${pathDetails}). The file there was kept as it was. The document is still at its old path${still}. Move it to a different path if it still needs moving.`;
  }
  if (params.reason === 'lost') {
    const to = params.movedTo ? ` (${librarianUri('document_store', mountPoint, params.movedTo)})` : '';
    const edit = params.editLost ? ' An edit to the deleted document announced earlier was not saved either.' : '';
    const after = params.newPathFilled
      ? `The file now at the new path${to} was put there separately. It is saved and can be used, but it is not the document that was to be moved. The deleted document is no longer at its old path (${pathDetails}) either; any file there now is a different one.${edit}`
      : `The document is not at the new path${to}, and it is no longer at its old path (${pathDetails}). Any file at either path now is a different one.${edit} Do not use either path to refer to the deleted document.`;
    return `File not moved: the move of "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} announced earlier was not made, because the document had been deleted in the meantime. ${after}`;
  }
  return `Edit not saved: an edit to "${displayTitle}" in ${scopeLabel('document_store', mountPoint)} announced earlier was not saved, because the document had been changed by someone else in the meantime. The text on file was kept as it was. Read the document again before editing it (${pathDetails}).`;
}

export async function postLibrarianEditRefusedAnnouncement(
  given: LibrarianEditRefusedAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters) return null;
  return postLibrarianMessage(
    params.chatId, buildEditRefusedContent(params), buildEditRefusedOpaqueContent(params), 'edit-refused',
    [], null, null, params.toldRoom ? [] : storesOf(params),
  );
}

/**
 * None of a background turn's document changes were saved: the store would not
 * take them, and the turn itself was kept (`prepareBestEffort`, job
 * dispatcher). Each was announced as made. Folder-backed stores are changed at
 * once, on disk, so theirs stand.
 */
export async function postLibrarianChangesLostAnnouncement(given: { chatId: string }): Promise<MessageEvent | null> {
  return postLibrarianMessage(
    given.chatId,
    'The Librarian regrets to report a calamity in the stacks. Every alteration lately announced this turn to a volume kept in a database-backed document store — each new book, amendment, removal and striking-off — was, at the very moment of filing, refused by the cabinet, and not one of them has been bound in. Those shelves stand precisely as they did before the turn began. (Volumes kept in an ordinary folder on disk are not affected.) Pray look at each book afresh before attempting the work again.',
    'Document changes not saved: none of the changes to documents in database-backed document stores announced earlier in this turn were saved, because of an error when they were stored. New files, edits, moves and deletions are all affected. Those stores are as they were before the turn. Changes to files in folder-backed stores were made and still stand. Read each document again before repeating a change.',
    'edit-refused', [], null, null, [],
  );
}

export interface LibrarianMoveAnnouncement {
  chatId: string;
  oldDisplayTitle: string;
  newDisplayTitle: string;
  oldUri: string;
  newUri: string;
  scope: 'project' | 'document_store' | 'general';
  mountPoint?: string | null;
  origin: LibrarianActorOrigin;
  isFolder: boolean;
  /** When true, suppress the announcement (the document is character_read:false). */
  hiddenFromCharacters?: boolean;
}

export function buildMoveContent(params: LibrarianMoveAnnouncement): string {
  const { oldDisplayTitle, newDisplayTitle, oldUri, newUri, scope, mountPoint, origin, isFolder } = params;
  const where = scopeLabel(scope, mountPoint);
  const who = actorLabel(origin);
  const thing = isFolder ? 'shelf' : 'volume';
  return `The Librarian has relocated the ${thing} "${oldDisplayTitle}" within ${where} at ${who} — it now rests as "${newDisplayTitle}", and the card in the catalogue has been amended to suit. Subsequent references should use the new address (was ${oldUri}, now ${newUri}).`;
}

export function buildMoveOpaqueContent(params: LibrarianMoveAnnouncement): string {
  const { oldDisplayTitle, newDisplayTitle, oldUri, newUri, scope, mountPoint, isFolder } = params;
  const where = scopeLabel(scope, mountPoint);
  const noun = isFolder ? 'Folder' : 'File';
  return `${noun} moved in ${where}: "${oldDisplayTitle}" → "${newDisplayTitle}". Subsequent references should use the new address (was ${oldUri}, now ${newUri}).`;
}

export interface LibrarianCopyAnnouncement {
  chatId: string;
  sourceDisplayTitle: string;
  destDisplayTitle: string;
  sourceMountPoint: string;
  destMountPoint: string;
  sourceUri: string;
  destUri: string;
  origin: LibrarianActorOrigin;
  /** When true, suppress the announcement (the source document is character_read:false). */
  hiddenFromCharacters?: boolean;
}

export function buildCopyContent(params: LibrarianCopyAnnouncement): string {
  const { sourceDisplayTitle, destDisplayTitle, sourceMountPoint, destMountPoint, sourceUri, destUri, origin } = params;
  const who = actorLabel(origin);
  return `The Librarian has transcribed a copy of "${sourceDisplayTitle}" from the document store "${sourceMountPoint}" into "${destMountPoint}" at ${who} — the original remains where it sat, and a faithful duplicate now answers to "${destDisplayTitle}" (from ${sourceUri} to ${destUri}).`;
}

export function buildCopyOpaqueContent(params: LibrarianCopyAnnouncement): string {
  const { sourceDisplayTitle, destDisplayTitle, sourceMountPoint, destMountPoint, sourceUri, destUri } = params;
  return `File copied: "${sourceDisplayTitle}" from "${sourceMountPoint}" to "${destMountPoint}" as "${destDisplayTitle}" (from ${sourceUri} to ${destUri}).`;
}

export interface LibrarianBlobWriteAnnouncement {
  chatId: string;
  displayTitle: string;
  uri: string;
  mountPoint?: string | null;
  mimeType: string;
  sizeBytes: number;
  description?: string;
  origin: LibrarianActorOrigin;
  /** Suppress when the file is closed to characters: its frontmatter or its folder says so. */
  hiddenFromCharacters?: boolean;
}

export function buildBlobWriteContent(params: LibrarianBlobWriteAnnouncement): string {
  const { displayTitle, uri, mountPoint, mimeType, sizeBytes, description, origin } = params;
  const where = mountPoint ? `the document store "${mountPoint}"` : 'the document store';
  const who = actorLabel(origin);
  const kindPhrase = isImageMime(mimeType) ? 'illustration' : 'asset';
  const lead = `The Librarian has affixed the ${kindPhrase} "${displayTitle}" to ${where} at ${who} — ${mimeType}, ${sizeBytes} bytes (${uri}).`;
  const trimmed = description?.trim();
  return trimmed ? `${lead}\n\nThe catalogue describes it thus: ${trimmed}` : lead;
}

export function buildBlobWriteOpaqueContent(params: LibrarianBlobWriteAnnouncement): string {
  const { displayTitle, uri, mountPoint, mimeType, sizeBytes, description } = params;
  const where = mountPoint ? `the document store "${mountPoint}"` : 'the document store';
  const kindWord = isImageMime(mimeType) ? 'Image' : 'Asset';
  const lead = `${kindWord} added: "${displayTitle}" to ${where} — ${mimeType}, ${sizeBytes} bytes (${uri}).`;
  const trimmed = description?.trim();
  return trimmed ? `${lead}\n\nDescription: ${trimmed}` : lead;
}

export async function postLibrarianWriteAnnouncement(
  given: LibrarianWriteAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters) return null;
  // An edit with an empty diff means nothing actually changed — stay silent.
  if (params.change.kind === 'edited' && !params.change.diff.trim()) {
    return null;
  }
  const content = buildWriteContent(params);
  const opaqueContent = buildWriteOpaqueContent(params);
  const verb = params.change.kind === 'created' ? 'created' : 'edited';
  const kindLabel = params.origin.kind === 'by-user' ? `${verb}-by-user` : `${verb}-by-character`;
  return postLibrarianMessage(params.chatId, content, opaqueContent, kindLabel, [], null, null, storesOf(params));
}

export async function postLibrarianMoveAnnouncement(
  given: LibrarianMoveAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters) return null;
  const content = buildMoveContent(params);
  const opaqueContent = buildMoveOpaqueContent(params);
  const kindLabel = params.origin.kind === 'by-user' ? 'moved-by-user' : 'moved-by-character';
  return postLibrarianMessage(params.chatId, content, opaqueContent, kindLabel, [], null, null, storesOf(params));
}

export async function postLibrarianCopyAnnouncement(
  params: LibrarianCopyAnnouncement,
): Promise<MessageEvent | null> {
  if (params.hiddenFromCharacters) return null;
  const content = buildCopyContent(params);
  const opaqueContent = buildCopyOpaqueContent(params);
  const kindLabel = params.origin.kind === 'by-user' ? 'copied-by-user' : 'copied-by-character';
  return postLibrarianMessage(params.chatId, content, opaqueContent, kindLabel, [], null, null, [params.sourceMountPoint, params.destMountPoint]);
}

export async function postLibrarianBlobWriteAnnouncement(
  given: LibrarianBlobWriteAnnouncement,
): Promise<MessageEvent | null> {
  const params = await withAnnouncedStore(given);
  if (params.hiddenFromCharacters) return null;
  const content = buildBlobWriteContent(params);
  const opaqueContent = buildBlobWriteOpaqueContent(params);
  const kindLabel = params.origin.kind === 'by-user' ? 'blob-written-by-user' : 'blob-written-by-character';
  return postLibrarianMessage(params.chatId, content, opaqueContent, kindLabel, [], null, null, storesOf(params));
}

// ---------------------------------------------------------------------------
// Phase F: conversation-summary whispers. Replaces the per-turn `## Previous
// Conversation Summary` system-prompt block. Posted whenever the chat's
// `contextSummary` is regenerated by the cheap-LLM summariser. The one caller
// (`lib/chat/context-summary.ts`) posts it as a broadcast
// (`targetParticipantIds: null`) — the whole chat shares one summary. There is
// no per-character catch-up summary built from presence windows.
// ---------------------------------------------------------------------------

/**
 * Announcement that the user has uploaded one or more image files inline as
 * attachments on their next message. The bytes are already carried by the
 * user's own message (`attachments: [fileId, ...]`), so this whisper does NOT
 * re-attach them — its sole job is to surface each file's UUID in the chat
 * transcript so the LLM has the handle required to call `describe_image` /
 * `keep_image` / `show_image`. Mirrors the avatar / background announcements posted by the
 * Lantern notifications writer.
 *
 * Non-image uploads are out of scope: the photo album tools only operate on
 * images, so non-image attachments don't need this whisper.
 */
export interface LibrarianUploadAnnouncement {
  chatId: string;
  uploads: Array<{ fileId: string; filename: string }>;
}

export function buildUploadContent(params: LibrarianUploadAnnouncement): string {
  const { uploads } = params;
  if (uploads.length === 0) return '';
  if (uploads.length === 1) {
    const { fileId, filename } = uploads[0];
    return `The Librarian has catalogued the user's freshly-uploaded illustration "${filename}" under uuid \`${fileId}\`. The bytes ride with the user's message, and if your eyes read pictures you are looking at it already. If they do not — or if you want the particulars set down in words — call describe_image with that uuid and the Librarian will read it aloud to you. It may also be filed in your own album with keep_image, or held up to the room again later with show_image; neither of those shows it to you.`;
  }
  const list = uploads.map(u => `- "${u.filename}" — uuid \`${u.fileId}\``).join('\n');
  return `The Librarian has catalogued the user's freshly-uploaded illustrations. The bytes ride with the user's message, and if your eyes read pictures you are looking at them already. If they do not — or if you want the particulars set down in words — call describe_image with the uuid of any of them. Each may also be filed in your own album with keep_image, or held up to the room again later with show_image; neither of those shows it to you:\n\n${list}`;
}

export function buildUploadOpaqueContent(params: LibrarianUploadAnnouncement): string {
  const { uploads } = params;
  if (uploads.length === 0) return '';
  if (uploads.length === 1) {
    const { fileId, filename } = uploads[0];
    return `The user has uploaded an illustration: "${filename}" — uuid \`${fileId}\`. The bytes ride with the user's message, so a vision-capable model can see it already. To have its contents described in words, call describe_image with that uuid. keep_image files it in your album and show_image shows it to the room again; neither one shows it to you.`;
  }
  const list = uploads.map(u => `- "${u.filename}" — uuid \`${u.fileId}\``).join('\n');
  return `The user has uploaded illustrations. The bytes ride with the user's message, so a vision-capable model can see them already. To have any of them described in words, call describe_image with its uuid. keep_image files one in your album and show_image shows it to the room again; neither one shows it to you:\n\n${list}`;
}

export async function postLibrarianUploadAnnouncement(
  params: LibrarianUploadAnnouncement,
): Promise<MessageEvent | null> {
  if (params.uploads.length === 0) return null;
  const content = buildUploadContent(params);
  const opaqueContent = buildUploadOpaqueContent(params);
  // Leave the announcement's `attachments` array empty — the user's own
  // message already carries the file ids, and the lantern-image walker only
  // looks at ASSISTANT attachments, so duplicating here would double-feed any
  // future vision-bearing walker without buying anything for the photo-album
  // surface.
  return postLibrarianMessage(params.chatId, content, opaqueContent, 'uploaded', [], null, null, []);
}

export const SUMMARY_CONTENT_PREFIX =
  'The Librarian deposits a précis of the conversation to date upon the table — file it for reference:';

export const SUMMARY_OPAQUE_CONTENT_PREFIX =
  'Précis of the conversation to date — file it for reference:';

export interface LibrarianSummaryAnnouncement {
  chatId: string;
  summary: string;
  /**
   * Participant IDs that should receive this summary as a whisper. When
   * provided, the summary becomes a private message visible only to the
   * sender and the listed participants.
   */
  targetParticipantIds?: string[] | null;
  /**
   * Phase 3c: anchor tying this whisper to the compaction generation under
   * which it was produced. The summarisation pipeline sweeps stale anchors
   * deterministically when `compactionGeneration` bumps. NULL is permitted
   * for legacy callers; the sweep treats null as "older than current".
   */
  summaryAnchor?: { compactionGeneration: number } | null;
}

export function buildSummaryContent(summary: string): string {
  return [
    SUMMARY_CONTENT_PREFIX,
    '',
    summary.trim(),
  ].join('\n');
}

export function buildSummaryOpaqueContent(summary: string): string {
  return [
    SUMMARY_OPAQUE_CONTENT_PREFIX,
    '',
    summary.trim(),
  ].join('\n');
}

export async function postLibrarianSummaryAnnouncement(
  params: LibrarianSummaryAnnouncement,
): Promise<MessageEvent | null> {
  if (!params.summary || params.summary.trim().length === 0) {
    return null;
  }
  const content = buildSummaryContent(params.summary);
  const opaqueContent = buildSummaryOpaqueContent(params.summary);
  return postLibrarianMessage(
    params.chatId,
    content,
    opaqueContent,
    'summary',
    [],
    params.targetParticipantIds ?? null,
    params.summaryAnchor ?? null,
    [],
  );
}

// ============================================================================
// Running histories (docs/developer/features/complete/scene-closing-and-history.md)
// ============================================================================

export interface LibrarianHistoryFilingAnnouncement {
  chatId: string;
  /** The history's name: its project's or group's name, or "Quilltap General". */
  historyName: string;
  /** How many items came from this chat. Never the items themselves. */
  itemCount: number;
}

function itemsPhrase(count: number): string {
  return count === 1 ? 'one item' : `${count} items`;
}

export function buildHistoryFilingContent(params: LibrarianHistoryFilingAnnouncement): string {
  return `The Librarian blots a fresh page of the ${params.historyName} history and notes that ${itemsPhrase(params.itemCount)} from this conversation now stand in the record.`;
}

export function buildHistoryFilingOpaqueContent(params: LibrarianHistoryFilingAnnouncement): string {
  return `The ${params.historyName} history was updated: ${itemsPhrase(params.itemCount)} from this conversation were filed.`;
}

/** One line in a chat a sweep drew from: the history's name and the count, no item text. */
export async function postLibrarianHistoryFilingAnnouncement(
  params: LibrarianHistoryFilingAnnouncement,
): Promise<MessageEvent | null> {
  if (params.itemCount <= 0) return null;
  return postLibrarianMessage(
    params.chatId,
    buildHistoryFilingContent(params),
    buildHistoryFilingOpaqueContent(params),
    'history-filed', [], null, null, [],
  );
}

export interface LibrarianSceneCloseAnnouncement {
  chatId: string;
  /** The close's title (drawn only from what the whole room heard). */
  title: string;
  dismissed: boolean;
  /** Where things were filed: each destination's name and how many items went there. */
  destinations: Array<{ name: string; itemCount: number }>;
  /** Items kept to their witnesses' own memories. */
  witnessItemCount: number;
}

export function buildSceneCloseContent(params: LibrarianSceneCloseAnnouncement): string {
  if (params.dismissed) {
    return `The Librarian closes the ledger on "${params.title || 'the scene'}" and, by request, files nothing from it.`;
  }
  const parts: string[] = [];
  if (params.witnessItemCount > 0) parts.push(`${itemsPhrase(params.witnessItemCount)} for those who were there`);
  for (const d of params.destinations) parts.push(`${itemsPhrase(d.itemCount)} to the ${d.name} history`);
  const where = parts.length > 0 ? parts.join('; ') : 'nothing further';
  return `The Librarian closes the ledger on "${params.title || 'the scene'}" and files ${where}.`;
}

export function buildSceneCloseOpaqueContent(params: LibrarianSceneCloseAnnouncement): string {
  if (params.dismissed) return `The scene "${params.title || 'untitled'}" was closed; nothing was filed from it.`;
  const parts: string[] = [];
  if (params.witnessItemCount > 0) parts.push(`${itemsPhrase(params.witnessItemCount)} for those present`);
  for (const d of params.destinations) parts.push(`${itemsPhrase(d.itemCount)} to the ${d.name} history`);
  return `The scene "${params.title || 'untitled'}" was closed. Filed: ${parts.length > 0 ? parts.join('; ') : 'nothing'}.`;
}

/** One line when the operator closes a stretch: the title and where things went, with counts and no item text. */
export async function postLibrarianSceneCloseAnnouncement(
  params: LibrarianSceneCloseAnnouncement,
): Promise<MessageEvent | null> {
  return postLibrarianMessage(
    params.chatId,
    buildSceneCloseContent(params),
    buildSceneCloseOpaqueContent(params),
    'scene-closed', [], null, null, [],
  );
}
