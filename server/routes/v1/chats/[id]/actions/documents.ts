/**
 * Chats API v1 - Document Mode Actions
 *
 * Handles document mode actions for Scriptorium Phase 3.5:
 * - open-document: Open a document alongside the chat
 * - close-document: Close the document pane
 * - read-document: Read file content for the document editor
 * - write-document: Write file content from the document editor
 * - rename-document: Rename the active document's file (filesystem or database-backed)
 *
 * The file mechanics live in the document core (`lib/documents/core`), reached
 * through the operator layer (`lib/documents/operator-doc-actions` and
 * `operator-doc-http`), which the chat-less standalone route
 * (`/api/v1/documents`) drives too. This module adds what is chat-specific:
 * chat_documents row tracking, the chat's documentMode flag, and Librarian
 * announcements.
 */

import { z } from 'zod';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { logger } from '@/lib/logger';
import { successResponse, badRequest, notFound, serverError, errorResponse, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { readJsonBody } from '@/lib/api/request-body';
import type { DocEditScope } from '@/lib/doc-edit';
import { isTextOfClosedFile, type GivenFile } from '@/lib/mount-index/closed-file-text';
import { resolveCastPool } from '@/lib/mount-index/reach';
import {
  resolveOperatorDocPath,
  classifyResolvedTarget,
  listAllReadableStores,
  resolveGeneralLibrary,
  documentAccessContextForChat,
  storeOptionFor,
  type DocumentAccessContext,
  type AccessibleStoreOption,
  type LibraryTarget,
} from '@/lib/documents/operator-doc-actions';
import { documentExists, readDocument, openDocumentRow, openDocumentsBeforeMove, sweepChatDocumentsAfterMove } from '@/lib/documents/core';
import {
  documentTargetFields,
  openDocumentFields,
  writeDocumentFields,
  resolveDocumentForRoute,
  openDocumentResponse,
  openedDocumentPayload,
  readDocumentResponse,
  writeDocumentResponse,
  resolveRenameTarget,
  renameDocumentResponse,
  deleteDocumentResponse,
  dedupeRecentDocuments,
  recentDocumentsResponse,
  chatDocumentPayload,
  type DocumentHttpLog,
} from '@/lib/documents/operator-doc-http';
import {
  postLibrarianOpenAnnouncement,
  postLibrarianRenameAnnouncement,
  postLibrarianSaveAnnouncement,
  postLibrarianDeleteAnnouncement,
  contentHiddenFromCharacters,
  documentHiddenFromCharacters,
} from '@/lib/services/librarian-notifications/writer';
import { fileHiddenAtNewPath } from '@/lib/services/librarian-notifications/hidden-at-new-path';
import { changeOpenDocuments, refreshDocumentMode } from '@/lib/chat-documents/document-mode';
import { beforeDocumentDelete } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { getErrorMessage } from '@/lib/error-utils';
import { MAX_RECENT_DOCUMENTS } from '@/lib/chat-documents/constants';
import { recordedMountPoint, storeNameLookup } from '@/lib/chat-documents/store-ref';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import path from 'path';
import { closeDocumentSchema, renameDocumentSchema } from '@/lib/api/contract/schemas/chats';
import { readOr } from '@/lib/database/repositories/read-or';

export type {
  AccessibleStoreKind,
  AccessibleStoreOption,
} from '@/lib/documents/operator-doc-actions';

// ============================================================================
// Schemas
// ============================================================================

// A chat has a project to resolve the legacy on-disk `project` scope against,
// and it is the default: the standalone route cannot offer it.
const chatScopeSchema = z.enum(['project', 'document_store', 'general']).default('project');

const openDocumentSchema = z.object({
  ...openDocumentFields(chatScopeSchema),
  mode: z.enum(['split', 'focus']).default('split'),
});

const readDocumentSchema = z.object(documentTargetFields(chatScopeSchema));

const writeDocumentSchema = z.object({
  ...writeDocumentFields(chatScopeSchema),
  /** Pre-formatted diff content from the client; when present, a Librarian save announcement is posted */
  diffContent: z.string().optional(),
});

/**
 * Resolve the chat_documents row a per-document action targets: the named row
 * (verified to belong to the chat) when `chatDocumentId` is given, otherwise the
 * earliest-opened active document (legacy single-pane fallback).
 */
async function resolveTargetDocument(
  repos: RequestContext['repos'],
  chatId: string,
  chatDocumentId: string | undefined,
): Promise<ChatDocument | null> {
  if (chatDocumentId) {
    const doc = await repos.chatDocuments.findById(chatDocumentId);
    return doc && doc.chatId === chatId ? doc : null;
  }
  return repos.chatDocuments.findActiveForChat(chatId);
}

async function getChatContext(
  chatId: string,
  { repos }: RequestContext
): Promise<DocumentAccessContext | null> {
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return null;
  }
  return documentAccessContextForChat(chat);
}

/** The document a chat_documents row names, as the operator layer addresses it. */
function documentTargetOf(doc: ChatDocument): { filePath: string; scope: DocEditScope; mountPoint?: string } {
  return {
    filePath: doc.filePath,
    scope: doc.scope as DocEditScope,
    mountPoint: doc.mountPoint ?? undefined,
  };
}

/** How this route's log lines name the file, and the chat they belong to. */
function documentLog(chatId: string): DocumentHttpLog {
  return { subject: 'document', fields: { chatId } };
}

// ============================================================================
// Action Handlers
// ============================================================================

/**
 * Recent documents for the Open-Document picker.
 *
 * Starts with the current chat's documents, then folds in recently-opened
 * documents from other chats (every opened doc persists as a chat_documents
 * row, so this is durable across chats). The list is deduped by file identity
 * — current-chat rows win the dedupe so a file touched in this chat keeps its
 * "this chat first" placement — and capped at MAX_RECENT_DOCUMENTS.
 */
export async function handleRecentDocuments(
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    // This chat's own documents (always shown first, in full) plus a window of
    // the most-recently-updated documents from every other chat. Fetching the
    // current chat separately guarantees its docs lead even when other chats
    // have churned past the global window.
    const fetchLimit = Math.max(MAX_RECENT_DOCUMENTS * 5, 50);
    const [thisChatDocs, globalRecent] = await Promise.all([
      repos.chatDocuments.findByChatId(chatId),
      repos.chatDocuments.findRecentAcrossChats(fetchLimit),
    ]);

    const byUpdatedDesc = (a: ChatDocument, b: ChatDocument) =>
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    const thisChat = [...thisChatDocs].sort(byUpdatedDesc);
    const otherChats = globalRecent.filter(doc => doc.chatId !== chatId); // already newest-first

    // Dedupe over the concatenation (this-chat ahead of others) so a file opened
    // in both this chat and elsewhere keeps its "this chat first" placement.
    const ordered = dedupeRecentDocuments([...thisChat, ...otherChats], MAX_RECENT_DOCUMENTS);

    const thisChatReturned = ordered.filter(doc => doc.chatId === chatId).length;
    logger.debug('Resolved recent documents for picker', {
      chatId,
      thisChatTotal: thisChat.length,
      otherChatsWindow: otherChats.length,
      returned: ordered.length,
      fromThisChat: thisChatReturned,
      fromOtherChats: ordered.length - thisChatReturned,
    });

    return recentDocumentsResponse(ordered, chatId, await storeNameLookup(repos));
  } catch (error) {
    logger.error('Failed to get recent documents', {
      chatId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to get recent documents');
  }
}

/**
 * The project's official document store, surfaced as the picker's left-column
 * "Project library" button so it browses and opens the same mount the
 * `project` scope resolves to. Null when the chat has no project or the project
 * has no official mount (legacy on-disk project files — the button falls back
 * to `project` scope there).
 */
/**
 * Document stores reachable from this chat, for the Open-Document picker's
 * right-column accordions. Mirrors `collectAccessibleMountPointIds`: every
 * participant's character vault, the official + linked stores of every group a
 * character participant belongs to, each document store linked to the chat's
 * project, plus the instance-wide "Quilltap General" mount (always accessible).
 * The client buckets the result by storeType/mountType into Character Vaults /
 * Group Files / Database-backed / Filesystem-backed. Group stores carry
 * `isGroupStore: true` so they bucket into Group Files regardless of backing.
 *
 * Two stores are held back, because each has its own left-column button: the
 * project's *official* mount ("Project library", returned as `projectLibrary`)
 * and Quilltap General ("General library", returned as `generalLibrary`).
 *
 * When `opts.all` is set (the picker's "look everywhere" mode) the chat-reach
 * restriction is dropped and EVERY store that may be read is returned — character vaults
 * labelled by their owning character's name — still holding back only the
 * project-official mount and Quilltap General. The operator may open any of these because the
 * operator document actions resolve with `operatorOverride`.
 */
export async function handleAccessibleStores(
  chatId: string,
  { repos, user }: RequestContext,
  opts: { all?: boolean } = {}
): Promise<ApiResponse> {
  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return notFound('Chat');
    }

    // The project's official mount and Quilltap General are the left-column
    // "Project library" and "General library" buttons, so keep them out of
    // the accordions to avoid duplication.
    const seen = new Set<string>();
    const generalLibrary = await resolveGeneralLibrary(repos);
    if (generalLibrary) seen.add(generalLibrary.mountPointId);
    let projectLibrary: LibraryTarget | null = null;
    const { projectId } = chat;
    if (projectId) {
      // The row has the pointer, and the library is where a damaged file is mended.
      const project = await readOr(null, () => repos.projects.findByIdRaw(projectId), 'the library of the project is listed as an ordinary linked store');
      if (project?.officialMountPointId) {
        seen.add(project.officialMountPointId);
        const officialMp = await repos.docMountPoints.findById(project.officialMountPointId);
        if (officialMp && storeMayBeRead(officialMp)) {
          projectLibrary = {
            mountPointId: officialMp.id,
            name: officialMp.name,
            mountType: officialMp.mountType,
          };
        }
      }
    }

    // The chat's reach as a cast: every live character participant's vault,
    // the union of their groups' stores, the project's stores and General —
    // one walk (`resolveCastPool`). The group tier is surfaced as its own
    // "Group Files" bucket in both default and look-everywhere modes.
    const castIds = chat.participants
      .filter((p) => p.type === 'CHARACTER' && !!p.characterId && p.status !== 'removed')
      .map((p) => p.characterId as string);
    const reach = await resolveCastPool({ userId: user.id, projectId: chat.projectId ?? null, characterIds: castIds });
    const groupMountIds = new Set(reach.groupMountPointIds);

    let stores: AccessibleStoreOption[];

    if (opts.all) {
      // "Look everywhere": every store that may be read, regardless of chat reach.
      stores = await listAllReadableStores(repos, { exclude: seen, groupMountIds });
    } else {
      // Default: only stores reachable from this chat, nearest tier first
      // (character > group > project).
      stores = [];

      // 1. Participant character vaults.
      for (const { characterId, mountPointId } of reach.castVaults) {
        if (seen.has(mountPointId)) continue;
        const mp = await repos.docMountPoints.findById(mountPointId);
        if (!mp || !storeMayBeRead(mp)) continue;
        const character = await readOr(null, () => repos.characters.findByIdRaw(characterId), 'the vault is listed without the name of its character');
        stores.push(storeOptionFor(mp, 'character', {
          owner: { id: characterId, name: character?.name },
        }));
        seen.add(mp.id);
      }

      // 2. Group stores — official + linked stores of every group a character
      //    participant belongs to.
      for (const id of reach.groupMountPointIds) {
        if (seen.has(id)) continue;
        const mp = await repos.docMountPoints.findById(id);
        if (!mp || !storeMayBeRead(mp)) continue;
        stores.push(storeOptionFor(mp, 'document-store', { isGroupStore: true }));
        seen.add(mp.id);
      }

      // 3. Document stores linked to the chat's project.
      for (const id of reach.projectMountPointIds) {
        if (seen.has(id)) continue;
        const mp = await repos.docMountPoints.findById(id);
        if (!mp || !storeMayBeRead(mp)) continue;
        stores.push(storeOptionFor(mp, 'document-store'));
        seen.add(mp.id);
      }
    }

    logger.debug('Resolved accessible document stores for picker', {
      chatId,
      mode: opts.all ? 'all' : 'chat',
      total: stores.length,
      hasProjectLibrary: projectLibrary !== null,
      hasGeneralLibrary: generalLibrary !== null,
      unreadTiers: reach.unread.length,
      characterVaults: stores.filter(s => s.storeType === 'character').length,
      groupStores: stores.filter(s => s.isGroupStore).length,
      databaseStores: stores.filter(s => s.storeType === 'documents' && s.mountType === 'database' && !s.isGroupStore).length,
      filesystemStores: stores.filter(s => s.storeType === 'documents' && s.mountType !== 'database' && !s.isGroupStore).length,
    });

    return successResponse({ stores, projectLibrary, generalLibrary, unread: reach.unread });
  } catch (error) {
    logger.error('Failed to resolve accessible document stores', {
      chatId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to resolve accessible document stores');
  }
}

/**
 * List every open document for a chat (oldest-opened first). The tabbed
 * workspace calls this on mount to restore one editor pane/tab per open
 * document. Content is fetched separately per document via `read-document`.
 */
export async function handleOpenDocuments(
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    const docs = await repos.chatDocuments.findOpenForChat(chatId);
    const nameOf = await storeNameLookup(repos);

    return successResponse({
      documents: docs.map(doc => chatDocumentPayload(doc, nameOf)),
    });
  } catch (error) {
    logger.error('Failed to list open documents', {
      chatId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to list open documents');
  }
}

/**
 * Open a document alongside the chat
 */
export async function handleOpenDocument(
  req: Request,
  chatId: string,
  context: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const data = openDocumentSchema.parse(body);

  const chatContext = await getChatContext(chatId, context);
  if (!chatContext) {
    return badRequest('Chat not found');
  }

  const { repos } = context;
  const requestedScope = data.scope as DocEditScope;
  const effectiveScope: DocEditScope = !data.filePath && requestedScope === 'project' && !chatContext.projectId
    ? 'general'
    : requestedScope;

  const result = await openDocumentResponse(chatContext, {
    filePath: data.filePath,
    title: data.title,
    scope: effectiveScope,
    mountPoint: data.mountPoint,
    targetFolder: data.targetFolder,
  }, documentLog(chatId));
  if (!result.ok) {
    return result.response;
  }
  const { opened } = result;
  const { filePath, displayTitle, content } = opened;

  try {
    // The row names its store by id, so the document stays open — and stays
    // in the recent list — through a rename of the store.
    const doc = await changeOpenDocuments(async () => {
      const row = await openDocumentRow(chatId, {
        filePath,
        scope: effectiveScope,
        mountPoint: recordedMountPoint(effectiveScope, opened, data.mountPoint),
        mountPointId: opened.mountPointId,
        displayTitle,
      }, repos);
      const updatedChat = await repos.chats.update(chatId, {
        documentMode: data.mode,
      } as Record<string, unknown>);
      return updatedChat === null ? null : row;
    });
    if (!doc) return notFound('Chat');

    const librarianMessage = await postLibrarianOpenAnnouncement({
      chatId,
      displayTitle,
      filePath,
      scope: effectiveScope,
      mountPoint: doc.mountPoint,
      isNew: opened.isNew,
      origin: { kind: 'opened-by-user' },
      // A character_read:false document must not be announced to characters.
      hiddenFromCharacters: contentHiddenFromCharacters(content, filePath, opened.diskRelativePath),
    });

    return successResponse({
      ...openedDocumentPayload(opened, chatDocumentPayload(doc, await storeNameLookup(repos))),
      librarianMessage: librarianMessage ?? null,
    });
  } catch (error) {
    logger.error('Failed to open document', {
      chatId,
      filePath,
      error: getErrorMessage(error),
    });
    return serverError('Failed to open document');
  }
}

/**
 * Close one open document pane. With multiple documents open, the caller names
 * which one via `chatDocumentId`; the legacy single-pane route omits it and the
 * earliest-opened document is closed. `documentMode` is recomputed from the
 * remaining open set, so it only returns to `normal` once the last one closes.
 */
export async function handleCloseDocument(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const { chatDocumentId } = closeDocumentSchema.parse((await readJsonBody(req, {})) ?? {});

  try {
    await changeOpenDocuments(async () => {
      if (chatDocumentId) {
        await repos.chatDocuments.closeDocumentById(chatId, chatDocumentId);
      } else {
        await repos.chatDocuments.closeDocument(chatId);
      }
      await refreshDocumentMode(repos, chatId);
    });

    return successResponse({ success: true });
  } catch (error) {
    logger.error('Failed to close document', {
      chatId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to close document');
  }
}

/**
 * Read file content for the document editor
 */
export async function handleReadDocument(
  req: Request,
  chatId: string,
  context: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const data = readDocumentSchema.parse(body);

  const chatContext = await getChatContext(chatId, context);
  if (!chatContext) {
    return badRequest('Chat not found');
  }

  return readDocumentResponse(
    chatContext,
    { scope: data.scope as DocEditScope, filePath: data.filePath, mountPoint: data.mountPoint },
    documentLog(chatId),
  );
}

/**
 * Existence probe for a Document-Mode target — used to gate clickable
 * `qtap://` links in the Salon. Resolves `{ filePath, scope, mountPoint }`
 * through the same access-controlled path the read/open actions use and
 * returns `{ exists }` WITHOUT returning the file's bytes. Any resolution
 * failure (invalid path, inaccessible store, not found) yields
 * `{ exists: false }` so an unreachable URI simply stays plain text. The
 * reserved `self` authority resolves only when the chat has exactly one
 * character participant (its vault); otherwise it is treated as non-existent.
 */
export async function handleResolveDocument(
  req: Request,
  chatId: string,
  context: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const data = readDocumentSchema.parse(body);

  const chatContext = await getChatContext(chatId, context);
  if (!chatContext) {
    return badRequest('Chat not found');
  }

  try {
    const isSelf =
      data.scope === 'document_store' && (data.mountPoint ?? '').toLowerCase() === 'self';
    const selfCharacterId =
      isSelf && chatContext.characterIds.length === 1 ? chatContext.characterIds[0] : undefined;

    const resolved = await resolveOperatorDocPath(chatContext, {
      scope: data.scope as DocEditScope,
      filePath: data.filePath,
      mountPoint: data.mountPoint,
      // Operator surface (the human's Salon), matching read/open-document.
      characterId: selfCharacterId,
    });

    const exists = await documentExists(resolved);
    const kind = exists ? await classifyResolvedTarget(context.repos, resolved) : 'other'
    // The store's id rides along so the link opens its document by id: the
    // address may name the store by `self`, or by a name it has since given up.
    return successResponse({ exists, kind, mountPointId: recordedMountPoint(data.scope, resolved) });
  } catch (error) {
    logger.debug('resolve-document: path not resolvable; treating as non-existent', {
      chatId,
      filePath: data.filePath,
      scope: data.scope,
      mountPoint: data.mountPoint,
      error: getErrorMessage(error),
    });
    return successResponse({ exists: false, kind: 'other', mountPointId: null });
  }
}

/**
 * The chat's closed entry for a document whose file is not there, or null. A
 * file deleted elsewhere is closed in this chat too (`closeDocumentsOfDeletedFile`),
 * but a pane that shows it with unsaved text saves that first, and the save makes
 * the file again: the document is then open again as well (#1151). Asked before
 * the write. A path that cannot be resolved is left for the write to answer.
 */
async function closedEntryOfMissingFile(
  { repos }: RequestContext,
  chatId: string,
  chatContext: DocumentAccessContext,
  target: { filePath: string; scope: DocEditScope; mountPoint?: string },
): Promise<ChatDocument | null> {
  const entry = (await repos.chatDocuments.findByChatId(chatId)).find((row) => row.filePath === target.filePath
    && row.scope === target.scope && (row.mountPoint || null) === (target.mountPoint || null));
  if (!entry || entry.isActive) return null;
  const resolution = await resolveDocumentForRoute(chatContext, target, documentLog(chatId), 'write');
  return resolution.ok && !(await documentExists(resolution.resolved)) ? entry : null;
}

/** What names the save to {@link isTextOfClosedFile}. */
const SAVE = 'a save in Document Mode';

/**
 * The file a save is about to change, and whether it is closed to embedding as it stands:
 * the note of the save quotes that text too, and after the save nothing tells. Closed
 * when there is no file to ask about (it was deleted meanwhile, or the save makes a copy
 * of another one), or when it cannot be read.
 */
async function fileBeforeSave(
  chatId: string,
  chatContext: DocumentAccessContext,
  target: { filePath: string; scope: DocEditScope; mountPoint?: string },
): Promise<{ wasClosed: true } | { wasClosed: false; file: GivenFile }> {
  try {
    const resolved = await resolveOperatorDocPath(chatContext, target);
    const file = { mountPointId: resolved.mountPointId, relativePath: resolved.relativePath };
    const { content } = await readDocument(resolved);
    return await isTextOfClosedFile({ ...file, text: content }, SAVE) ? { wasClosed: true } : { wasClosed: false, file };
  } catch (error) {
    logger.debug('The old text of a saved document cannot be asked about; it counts as closed to embedding', {
      chatId, filePath: target.filePath, error: getErrorMessage(error),
    });
    return { wasClosed: true };
  }
}

/**
 * Write file content from the document editor
 */
export async function handleWriteDocument(
  req: Request,
  chatId: string,
  context: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const data = writeDocumentSchema.parse(body);

  const chatContext = await getChatContext(chatId, context);
  if (!chatContext) {
    return badRequest('Chat not found');
  }

  const target = { filePath: data.filePath, scope: data.scope as DocEditScope, mountPoint: data.mountPoint };
  const closedEntry = data.createOnly ? null : await closedEntryOfMissingFile(context, chatId, chatContext, target);
  const before = data.diffContent ? await fileBeforeSave(chatId, chatContext, target) : null;
  const written = await writeDocumentResponse(
    chatContext,
    {
      ...target,
      content: data.content,
      mtime: data.mtime,
      createOnly: data.createOnly,
    },
    documentLog(chatId),
  );
  if (!written.ok) {
    return written.response;
  }
  if (closedEntry) {
    logger.debug('A save made a deleted document again; it is open in its chat again', { chatId, chatDocumentId: closedEntry.id });
    await changeOpenDocuments(async () => {
      await context.repos.chatDocuments.update(closedEntry.id, { isActive: true });
      await refreshDocumentMode(context.repos, chatId);
    });
  }

  const librarianMessage = data.diffContent && before
    ? await postLibrarianSaveAnnouncement({
        chatId,
        diffContent: data.diffContent,
        scope: target.scope,
        mountPoint: target.mountPoint,
        quotesClosedFile: before.wasClosed || await isTextOfClosedFile({ ...before.file, text: data.content }, SAVE),
        // Derive from the content just written — its frontmatter is the
        // authority, and a brand-new hidden file isn't indexed yet.
        hiddenFromCharacters: contentHiddenFromCharacters(data.content, data.filePath, written.diskRelativePath),
      })
    : null;

  return successResponse({
    success: true,
    mtime: written.mtime,
    librarianMessage: librarianMessage ?? null,
  });
}

/**
 * Rename the active document's underlying file.
 *
 * The user types a new name in the DocumentPane title input; we treat that
 * input as the new basename (directory preserved). If the input has no
 * extension, the old extension is appended so users can type "backstory"
 * and get "backstory.md". Path separators are rejected — this is a rename
 * within the current directory, not a move.
 */
export async function handleRenameDocument(
  req: Request,
  chatId: string,
  context: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const data = renameDocumentSchema.parse(body);

  const { repos } = context;
  const doc = await resolveTargetDocument(repos, chatId, data.chatDocumentId);
  if (!doc) {
    return badRequest('No active document to rename');
  }

  const renameTarget = resolveRenameTarget(doc.filePath, data.newTitle);
  if (!renameTarget.ok) {
    return renameTarget.response;
  }
  const { newFilePath, newDisplayTitle } = renameTarget;

  if (renameTarget.unchanged) {
    return successResponse({
      document: chatDocumentPayload(doc, await storeNameLookup(repos)),
    });
  }

  const chatContext = await getChatContext(chatId, context);
  if (!chatContext) {
    return badRequest('Chat not found');
  }

  const target = documentTargetOf(doc);
  const resolution = await resolveDocumentForRoute(chatContext, target, documentLog(chatId), 'rename');
  if (!resolution.ok) {
    return resolution.response;
  }
  const resolvedOld = resolution.resolved;
  // Capture the read-policy BEFORE the rename moves the link off the old path,
  // so a character_read:false document isn't announced to characters. Nor is one
  // that its new name closes (`notes.txt` renamed `notes.md`).
  const hiddenFromCharacters = await documentHiddenFromCharacters(
    resolvedOld.mountPointId,
    resolvedOld.relativePath,
  ) || await fileHiddenAtNewPath(resolvedOld, { relativePath: newFilePath });

  // Asked before the rename, as every move asks it (#1141): where a link leads
  // is sure only while the file is still in its old place.
  const before = await openDocumentsBeforeMove(
    { scope: doc.scope, mountPoint: doc.mountPoint, mountPointId: resolvedOld.mountPointId, filePath: doc.filePath },
    { repos, chatId },
  );
  const renamed = await renameDocumentResponse(
    chatContext,
    resolvedOld,
    { scope: target.scope, mountPoint: target.mountPoint, oldFilePath: target.filePath, newFilePath },
    documentLog(chatId),
  );
  if (!renamed.ok) {
    return renamed.response;
  }

  const oldDisplayTitle = doc.displayTitle || path.basename(doc.filePath);
  const updated = await repos.chatDocuments.update(doc.id, {
    filePath: newFilePath,
    displayTitle: newDisplayTitle,
  });

  // Sweep any other chats' (or the standalone) recent-document rows still
  // pointing at the old path. The row above is already at newFilePath, so it
  // won't re-match here.
  await sweepChatDocumentsAfterMove(
    {
      scope: doc.scope,
      mountPoint: doc.mountPoint,
      mountPointId: resolvedOld.mountPointId,
      oldFilePath: doc.filePath,
      newFilePath,
      newDisplayTitle,
      before,
    },
    { repos, logFields: { chatId } },
  );

  const librarianMessage = await postLibrarianRenameAnnouncement({
    chatId,
    oldDisplayTitle,
    newDisplayTitle,
    oldFilePath: doc.filePath,
    newFilePath,
    scope: doc.scope as 'project' | 'document_store' | 'general',
    mountPoint: doc.mountPoint,
    hiddenFromCharacters,
  });

  // Null: the entry was closed for good while the file was being renamed. The
  // file has its new name all the same, and a failure here would have the
  // person rename it again, so the answer is the old entry under the new path.
  if (updated === null) logger.debug('A renamed document is no longer listed in its chat', { chatId, chatDocumentId: doc.id });
  const result = updated ?? doc;
  return successResponse({
    document: chatDocumentPayload(
      { id: result.id, filePath: newFilePath, scope: doc.scope, mountPoint: doc.mountPoint, displayTitle: newDisplayTitle },
      await storeNameLookup(repos),
    ),
    librarianMessage: librarianMessage ?? null,
  });
}

/**
 * Delete the active document's underlying file. Database-backed stores route
 * through deleteDatabaseDocument; filesystem scopes use fs.unlink. The chat's
 * document association is deactivated (mirrors handleCloseDocument), and the
 * Librarian announces the removal so characters present know the file is gone.
 */
export async function handleDeleteDocument(
  req: Request,
  chatId: string,
  context: RequestContext
): Promise<ApiResponse> {
  const { chatDocumentId } = closeDocumentSchema.parse((await readJsonBody(req, {})) ?? {});

  const { repos } = context;
  const doc = await resolveTargetDocument(repos, chatId, chatDocumentId);
  if (!doc) {
    return badRequest('No active document to delete');
  }

  const chatContext = await getChatContext(chatId, context);
  if (!chatContext) {
    return badRequest('Chat not found');
  }

  const target = documentTargetOf(doc);
  const resolution = await resolveDocumentForRoute(chatContext, target, documentLog(chatId), 'delete');
  if (!resolution.ok) {
    return resolution.response;
  }
  const { resolved } = resolution;

  // Capture the read-policy BEFORE the delete removes the link row, so a
  // character_read:false document isn't announced to characters, and where it is open.
  const { hiddenFromCharacters, closeDocuments } = await beforeDocumentDelete(
    { scope: doc.scope, mountPoint: doc.mountPoint, mountPointId: resolved.mountPointId, relativePath: resolved.relativePath },
    { repos, actingChatId: chatId, origin: async () => ({ kind: 'by-user' }) },
  );
  const deleted = await deleteDocumentResponse(resolved, target, documentLog(chatId));
  if (!deleted.ok) {
    return deleted.response;
  }

  await changeOpenDocuments(async () => {
    await repos.chatDocuments.closeDocumentById(chatId, doc.id);
    await refreshDocumentMode(repos, chatId);
  });
  // Every other place it is open: this chat by another path, other chats, a
  // tab with no chat. This chat is told below.
  await closeDocuments();

  const displayTitle = doc.displayTitle || path.basename(doc.filePath);

  const librarianMessage = await postLibrarianDeleteAnnouncement({
    chatId,
    displayTitle,
    filePath: doc.filePath,
    scope: doc.scope as 'project' | 'document_store' | 'general',
    mountPoint: doc.mountPoint,
    origin: { kind: 'by-user' },
    hiddenFromCharacters,
  });

  return successResponse({
    success: true,
    librarianMessage: librarianMessage ?? null,
  });
}
