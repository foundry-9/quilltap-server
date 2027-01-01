/**
 * Documents API v1 — Standalone (chat-less) Document Mode
 *
 * The left rail's Document Mode: open, read, write, rename, and delete
 * documents with no chat attached. Drives the same document core
 * (`lib/documents/core`, through `lib/documents/operator-doc-actions`) and the
 * same HTTP mapping (`lib/documents/operator-doc-http`) as the chat-scoped
 * document actions, but creates no
 * chat_documents rows for a chat and posts no Librarian announcements of its
 * own — there is no conversation to notify. A delete is the exception: chats
 * that have the file open are told that it was closed there.
 *
 * GET  /api/v1/documents?action=accessible-stores - every store that may be read (always "look everywhere")
 * POST /api/v1/documents?action=recent-documents  - recently-opened documents across all chats
 * POST /api/v1/documents?action=open-document     - read a document, or create a blank one
 * POST /api/v1/documents?action=read-document     - read file content for the editor
 * POST /api/v1/documents?action=resolve-document  - does a qtap:// target exist, and what is it (#248)
 * POST /api/v1/documents?action=read-diagram-source - the source of a diagram file an image links to (#768)
 * POST /api/v1/documents?action=write-document    - write file content (mtime-checked)
 * POST /api/v1/documents?action=rename-document   - rename the underlying file
 * POST /api/v1/documents?action=delete-document   - delete the underlying file
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { withCollectionActionDispatch } from '@/lib/api/middleware/actions';
import { successResponse, serverError, errorResponse, type ApiResponse } from '@/lib/api/responses';
import type { DocEditScope } from '@/lib/doc-edit';
import {
  STANDALONE_ACCESS_CONTEXT,
  classifyResolvedTarget,
  listAllReadableStores,
  resolveGeneralLibrary,
  resolveOperatorDocPath,
} from '@/lib/documents/operator-doc-actions';
import { documentExists, openDocumentRow, openDocumentsBeforeMove, sweepChatDocumentsAfterMove } from '@/lib/documents/core';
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
  documentStoreFields,
  type DocumentHttpLog,
} from '@/lib/documents/operator-doc-http';
import { beforeDocumentDelete } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { getErrorMessage } from '@/lib/error-utils';
import { readDiagramLinkSource } from '@/lib/documents/diagram-link-source';
import { MAX_RECENT_DOCUMENTS, STANDALONE_CHAT_ID } from '@/lib/chat-documents/constants';
import { recordedMountPoint, storeNameLookup } from '@/lib/chat-documents/store-ref';
import { API } from '@/lib/api/contract';

// ============================================================================
// Schemas
// ============================================================================

// No chat means no project context, so the legacy on-disk `project` scope is
// unresolvable here. Project files remain reachable through their project's
// official document store (`document_store` scope by mount name).
const standaloneScopeSchema = z.enum(['document_store', 'general']).default('general');

const openDocumentSchema = z.object(openDocumentFields(standaloneScopeSchema));

const readDocumentSchema = z.object(documentTargetFields(standaloneScopeSchema));

const writeDocumentSchema = z.object(writeDocumentFields(standaloneScopeSchema));

const renameDocumentSchema = z.object({
  ...documentTargetFields(standaloneScopeSchema),
  newTitle: z.string().min(1),
});

const deleteDocumentSchema = z.object(documentTargetFields(standaloneScopeSchema));

/**
 * A Markdown image link's target: a `qtap://` or `http(s)` address of a
 * diagram file, or (#769) a relative path with the `document` that holds the
 * link, which it is resolved against.
 */
const readDiagramSourceSchema = z.object({
  href: z.string().min(1).max(4096),
  document: z
    .object({
      ...documentTargetFields(standaloneScopeSchema),
      filePath: z.string().min(1).max(4096),
    })
    .optional(),
});

/** How this route's log lines name the file. No chat to attribute them to. */
const STANDALONE_LOG: DocumentHttpLog = { subject: 'standalone document' };

// ============================================================================
// Handlers
// ============================================================================

/**
 * Every store that may be read — the standalone picker is always in "look everywhere"
 * mode, since with no chat there is no narrower reach to default to. No
 * `projectLibrary` either (that button is the chat picker's project shortcut);
 * project-official mounts appear in the store accordions like any other store.
 * Quilltap General is `generalLibrary`, the "General library" button, and is
 * held back from the accordions.
 */
async function handleAccessibleStores(
  _req: Request,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  try {
    const generalLibrary = await resolveGeneralLibrary(repos);
    const stores = await listAllReadableStores(repos, {
      exclude: new Set(generalLibrary ? [generalLibrary.mountPointId] : []),
    });
    return successResponse({ stores, projectLibrary: null, generalLibrary });
  } catch (error) {
    logger.error('Failed to resolve stores for standalone document picker', {
      error: getErrorMessage(error),
    });
    return serverError('Failed to resolve accessible document stores');
  }
}

/**
 * Recently-opened documents across every chat (each open persists as a
 * chat_documents row). Project-scoped rows are filtered out — the standalone
 * surface has no project context to resolve them against.
 */
async function handleRecentDocuments(
  _req: Request,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  try {
    const fetchLimit = Math.max(MAX_RECENT_DOCUMENTS * 5, 50);
    const globalRecent = await repos.chatDocuments.findRecentAcrossChats(fetchLimit);

    // already newest-first
    const ordered = dedupeRecentDocuments(
      globalRecent.filter(doc => doc.scope !== 'project'),
      MAX_RECENT_DOCUMENTS,
    );

    return recentDocumentsResponse(ordered, null, await storeNameLookup(repos));
  } catch (error) {
    logger.error('Failed to get recent documents for standalone picker', {
      error: getErrorMessage(error),
    });
    return serverError('Failed to get recent documents');
  }
}

/**
 * Open a document standalone: read an existing file, or create a blank
 * "Untitled Document.md" when no `filePath` is given. The open is recorded as a
 * `chat_documents` row under the reserved {@link STANDALONE_CHAT_ID} sentinel so
 * it joins the cross-chat recent-documents history the picker reads — the left
 * rail's Document Mode has no conversation to attach the row to. No Librarian
 * announcement is posted (there is no chat to notify).
 */
async function handleOpenDocument(
  req: Request,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const data = openDocumentSchema.parse(body);

  const result = await openDocumentResponse(STANDALONE_ACCESS_CONTEXT, {
    filePath: data.filePath,
    title: data.title,
    scope: data.scope as DocEditScope,
    mountPoint: data.mountPoint,
    targetFolder: data.targetFolder,
  }, STANDALONE_LOG);
  if (!result.ok) {
    return result.response;
  }
  const { opened } = result;
  // The store by id: what the history row records and what the tab keeps, so
  // both outlive a rename of the store.
  const mountPoint = recordedMountPoint(data.scope, opened, data.mountPoint);

  // Record the open in recent-documents history. Failing to track must not
  // sink the open itself, so log and continue if the write throws.
  try {
    await openDocumentRow(STANDALONE_CHAT_ID, {
      filePath: opened.filePath,
      scope: data.scope,
      mountPoint,
      mountPointId: opened.mountPointId,
      displayTitle: opened.displayTitle,
    }, repos);
  } catch (trackError) {
    logger.warn('Failed to record standalone document in recent history', {
      filePath: opened.filePath,
      scope: data.scope,
      mountPoint: data.mountPoint,
      error: getErrorMessage(trackError),
    });
  }

  return successResponse({
    ...openedDocumentPayload(opened, {
      filePath: opened.filePath,
      scope: data.scope,
      ...documentStoreFields(mountPoint, await storeNameLookup(repos)),
      displayTitle: opened.displayTitle,
    }),
    isNew: opened.isNew,
  });
}

/** Read file content for the standalone editor. */
async function handleReadDocument(
  req: Request,
  _ctx: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const data = readDocumentSchema.parse(body);

  return readDocumentResponse(
    STANDALONE_ACCESS_CONTEXT,
    { scope: data.scope as DocEditScope, filePath: data.filePath, mountPoint: data.mountPoint },
    STANDALONE_LOG,
  );
}

/**
 * Whether a qtap:// link rendered outside any chat names something that exists,
 * and what kind of thing it is — the chat-less twin of the chat's
 * `resolve-document` (#248). Resolved with no chat's reach, so `self` and the
 * on-disk `project` scope are unresolvable here and read as absent.
 */
async function handleResolveDocument(
  req: Request,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const data = readDocumentSchema.parse(body);

  try {
    const resolved = await resolveOperatorDocPath(STANDALONE_ACCESS_CONTEXT, {
      scope: data.scope as DocEditScope,
      filePath: data.filePath,
      mountPoint: data.mountPoint,
    });
    const exists = await documentExists(resolved);
    const kind = exists ? await classifyResolvedTarget(repos, resolved) : 'other';
    logger.debug('standalone resolve-document', { filePath: data.filePath, scope: data.scope, mountPoint: data.mountPoint, exists, kind });
    // The store's id rides along so the link opens its document by id: the
    // address may name the store by a name it has since given up.
    return successResponse({ exists, kind, mountPointId: recordedMountPoint(data.scope, resolved) });
  } catch (error) {
    logger.debug('standalone resolve-document: path not resolvable; treating as non-existent', {
      filePath: data.filePath,
      scope: data.scope,
      mountPoint: data.mountPoint,
      error: getErrorMessage(error),
    });
    return successResponse({ exists: false, kind: 'other', mountPointId: null });
  }
}

/**
 * The source of the diagram file a Markdown image links to (#768): a qtap://
 * target read as the operator, or an http(s) URL fetched on the server through
 * `safeFetch` (never by the browser), capped in size. A relative target is
 * resolved against the folder of the `document` sent with it, inside that
 * document's own store (#769). A link that cannot be read is a 404 or 422 the
 * renderer answers by showing the plain link.
 */
async function handleReadDiagramSource(
  req: Request,
  _ctx: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const { href, document } = readDiagramSourceSchema.parse(body);
  const answer = await readDiagramLinkSource(
    href,
    document && { scope: document.scope, mountPoint: document.mountPoint ?? undefined, filePath: document.filePath },
  );
  if (answer.ok) {
    logger.debug('read-diagram-source', { href, engine: answer.engine, length: answer.source.length });
    return successResponse({ engine: answer.engine, source: answer.source });
  }
  logger.debug('read-diagram-source refused', { href, reason: answer.reason });
  const status = answer.reason === 'not-found' ? 404 : answer.reason === 'fetch-failed' ? 502 : 422;
  return errorResponse(answer.message, status, { code: answer.reason });
}

/** Write file content from the standalone editor (mtime-checked, no Librarian). */
async function handleWriteDocument(
  req: Request,
  _ctx: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const data = writeDocumentSchema.parse(body);

  const written = await writeDocumentResponse(
    STANDALONE_ACCESS_CONTEXT,
    {
      filePath: data.filePath,
      scope: data.scope as DocEditScope,
      mountPoint: data.mountPoint,
      content: data.content,
      mtime: data.mtime,
      createOnly: data.createOnly,
    },
    STANDALONE_LOG,
  );
  if (!written.ok) {
    return written.response;
  }

  return successResponse({ success: true, mtime: written.mtime });
}

/**
 * Rename a standalone document's underlying file. Same basename semantics as
 * the chat route: the new title keeps the directory, inherits the old
 * extension when none is typed, and may not contain path separators.
 */
async function handleRenameDocument(
  req: Request,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const data = renameDocumentSchema.parse(body);

  const renameTarget = resolveRenameTarget(data.filePath, data.newTitle);
  if (!renameTarget.ok) {
    return renameTarget.response;
  }
  const { newFilePath, newDisplayTitle } = renameTarget;

  if (renameTarget.unchanged) {
    return successResponse({
      document: {
        filePath: data.filePath,
        scope: data.scope,
        ...documentStoreFields(data.mountPoint, await storeNameLookup(repos)),
        displayTitle: newDisplayTitle,
      },
    });
  }

  const target = { scope: data.scope as DocEditScope, mountPoint: data.mountPoint, filePath: data.filePath };
  const resolution = await resolveDocumentForRoute(STANDALONE_ACCESS_CONTEXT, target, STANDALONE_LOG, 'rename');
  if (!resolution.ok) {
    return resolution.response;
  }

  // Asked before the rename, as every move asks it (#1141): where a link leads
  // is sure only while the file is still in its old place.
  const before = await openDocumentsBeforeMove(
    { scope: data.scope, mountPoint: data.mountPoint, mountPointId: resolution.resolved.mountPointId, filePath: data.filePath },
    { repos },
  );
  const renamed = await renameDocumentResponse(
    STANDALONE_ACCESS_CONTEXT,
    resolution.resolved,
    { scope: target.scope, mountPoint: target.mountPoint, oldFilePath: target.filePath, newFilePath },
    STANDALONE_LOG,
  );
  if (!renamed.ok) {
    return renamed.response;
  }

  // Keep the recent-documents history pointing at the new name.
  await sweepChatDocumentsAfterMove(
    {
      scope: data.scope,
      mountPoint: data.mountPoint,
      mountPointId: resolution.resolved.mountPointId,
      oldFilePath: data.filePath,
      newFilePath,
      newDisplayTitle,
      before,
    },
    { repos },
  );

  return successResponse({
    document: {
      filePath: newFilePath,
      scope: data.scope,
      ...documentStoreFields(
        recordedMountPoint(data.scope, resolution.resolved, data.mountPoint),
        await storeNameLookup(repos),
      ),
      displayTitle: newDisplayTitle,
    },
  });
}

/**
 * Delete a standalone document's underlying file. The chats that have it open
 * are told, and it is closed there.
 */
async function handleDeleteDocument(
  req: Request,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const data = deleteDocumentSchema.parse(body);

  const target = { scope: data.scope as DocEditScope, mountPoint: data.mountPoint, filePath: data.filePath };
  const resolution = await resolveDocumentForRoute(STANDALONE_ACCESS_CONTEXT, target, STANDALONE_LOG, 'delete');
  if (!resolution.ok) {
    return resolution.response;
  }

  // Asked while the file is still there.
  const { mountPointId, relativePath } = resolution.resolved;
  const { closeDocuments } = await beforeDocumentDelete(
    { scope: data.scope, mountPoint: data.mountPoint, mountPointId, relativePath },
    { repos, origin: async () => ({ kind: 'by-user' }) },
  );
  const deleted = await deleteDocumentResponse(resolution.resolved, target, STANDALONE_LOG);
  if (!deleted.ok) {
    return deleted.response;
  }
  await closeDocuments();

  return successResponse({ success: true });
}

// ============================================================================
// Route exports
// ============================================================================

export const GET = createContextHandler(
  withCollectionActionDispatch(API['/api/v1/documents'].GET, {
    'accessible-stores': handleAccessibleStores,
  })
);

export const POST = createContextHandler(
  withCollectionActionDispatch(API['/api/v1/documents'].POST, {
    'recent-documents': handleRecentDocuments,
    'open-document': handleOpenDocument,
    'read-document': handleReadDocument,
    'resolve-document': handleResolveDocument,
    'read-diagram-source': handleReadDiagramSource,
    'write-document': handleWriteDocument,
    'rename-document': handleRenameDocument,
    'delete-document': handleDeleteDocument,
  })
);
