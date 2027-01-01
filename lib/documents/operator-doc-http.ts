/**
 * Operator Document Actions — HTTP mapping
 *
 * The layer between the operator's document actions (`operator-doc-actions`,
 * over the document core `lib/documents/core`) and the two routes that drive
 * them: the chat-scoped actions
 * (`/api/v1/chats/[id]?action=…-document`) and the chat-less standalone route
 * (`/api/v1/documents?action=…`). Each helper here maps the core's outcomes
 * onto the status codes and messages the two routes share — a resolution
 * failure is a 400, a missing file a 404, a stale mtime or a taken rename
 * target a 409, a store that cannot take the write (being converted) or a
 * rename something else saved over while it was under way a 423,
 * a path the store or the disk refuses a 400 with a plain reason, anything
 * else a 500 with at most the system's error code (the log has the error
 * whole: its message can name a place on disk) — so a route keeps only what
 * is its own: chat_documents rows, Librarian announcements, the standalone
 * history sentinel. The open response, the recent-documents rows and path resolution
 * are shared here too, so the two routes do not copy them.
 *
 * The Zod shapes both routes validate against live here too, so the request
 * contract cannot drift between them; each route `.extend()`s with its own
 * additions (the chat route's editor `mode` and `diffContent`).
 *
 * @module lib/documents/operator-doc-http
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';
import { successResponse, badRequest, conflict, notFound, refusalResponse, serverFailure, errorResponse, type ApiResponse } from '@/lib/api/responses';
import type { DocEditScope, ResolvedPath } from '@/lib/doc-edit';
import { DatabaseStoreError } from '@/lib/mount-index/database-store';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import type { StoreNameLookup } from '@/lib/chat-documents/store-ref';
import {
  computeRenameTarget,
  deleteDocument,
  readDocument,
  renameDocument,
  viewTargetFor,
  DocumentConflictError,
  DocumentMissingError,
  DocumentReadOnlyError,
} from './core';
import {
  resolveOperatorDocPath,
  openDocumentFile,
  writeDocumentFile,
  type DocumentAccessContext,
  type OpenDocumentFileParams,
  type OpenedDocumentFile,
} from './operator-doc-actions';

// ============================================================================
// Request shapes
// ============================================================================

/**
 * The fields that name a document: its path, the scope it is addressed under,
 * and (for `document_store`) the mount. `scope` is the route's own enum —
 * the chat route accepts `project`, the standalone route cannot resolve it.
 */
/**
 * A document's mount, as clients send it. A chat's open-document row stores
 * `null` for anything outside a document store (Quilltap General, the
 * project), and Document Mode echoes the row back, so `null` is accepted and
 * read as "no mount" — refusing it turned every save of a General document
 * into a silent 400.
 */
const mountPointField = z.string().nullish().transform((value) => value ?? undefined);

export function documentTargetFields<S extends z.ZodType>(scope: S) {
  return {
    filePath: z.string(),
    scope,
    mountPoint: mountPointField,
  };
}

/** Open-document request: an existing `filePath`, or none to create a blank document. */
export function openDocumentFields<S extends z.ZodType>(scope: S) {
  return {
    filePath: z.string().optional(),
    title: z.string().optional(),
    scope,
    mountPoint: mountPointField,
    /**
     * Folder (relative to scope root) where a new blank document should land.
     * Forward-slash separated; ignored when `filePath` is provided. Empty/unset
     * means scope root.
     */
    targetFolder: z.string().optional(),
  };
}

/**
 * Write-document request: the target plus the content and the mtime it was
 * read at. `createOnly` asks for a new file instead: a path anything holds is
 * refused, and `mtime` is not read.
 */
export function writeDocumentFields<S extends z.ZodType>(scope: S) {
  return {
    ...documentTargetFields(scope),
    content: z.string(),
    mtime: z.number().optional(),
    createOnly: z.boolean().optional(),
  };
}

// ============================================================================
// Shared outcome shapes
// ============================================================================

/** A document identified by the request (scope already narrowed to the core's type). */
export interface DocumentTarget {
  filePath: string;
  scope: DocEditScope;
  mountPoint?: string;
}

/** The route should send this response and stop. */
export interface DocumentHttpFailure {
  ok: false;
  response: ApiResponse;
}

/**
 * How a route's log lines name the file and what they carry. The chat route
 * says `document` and adds `chatId`; the standalone route says
 * `standalone document`.
 */
export interface DocumentHttpLog {
  subject: string;
  fields?: Record<string, unknown>;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ============================================================================
// A failure
// ============================================================================

/** Codes the path resolver and the stores refuse a path with. Their messages are written for a reader and name no place on disk. */
const PATH_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'INVALID_PATH',
  'TRAVERSAL_ATTEMPT',
  'ACCESS_DENIED',
  'NOT_FOUND',
  'MISSING_CONTEXT',
  'UNSUPPORTED',
  'INVALID',
  'DEST_EXISTS',
  // Below a file of a database store, or a save where a folder is. A 409 would say here that the document changed.
  'PATH_TAKEN',
]);

/** Reasons whose own messages name a place on disk, so they are never sent: a path no file can have, and a store whose folder is not there. */
const PATH_ERRNO_REASONS: Readonly<Record<string, string>> = {
  EEXIST: 'part of that path is a file, not a folder',
  ENOTDIR: 'part of that path is a file, not a folder',
  EISDIR: 'that path is a folder, not a file',
  ENAMETOOLONG: 'that path is too long',
  ELOOP: 'that path goes round in a circle of links',
  PATH_OUTSIDE_BASE: 'that path leads outside the store',
  STORE_UNAVAILABLE: "the store's folder cannot be reached from the server",
};

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

/** Why the path itself cannot be used, for the person who sent it, or null when the path is not what is wrong. */
function pathRefusal(error: unknown): string | null {
  const code = errorCode(error);
  return PATH_REFUSAL_CODES.has(code) ? publicErrorMessage(error) : (PATH_ERRNO_REASONS[code] ?? null);
}

/**
 * The answer every action here gives a failure it has no better one for: a
 * path the store refuses is a 400 with the reason, and anything else a 500
 * with at most the system's error code. The log gets the error whole.
 *
 * @param verb what was attempted, as in "Could not <verb> <what>"
 * @param what the document as the client named it
 */
function documentFailure(
  error: unknown,
  verb: string,
  what: string,
  log: DocumentHttpLog,
  fields: Record<string, unknown>,
): ApiResponse {
  const logged = { ...log.fields, ...fields, code: errorCode(error) || undefined, error: getErrorMessage(error) };
  const badPath = pathRefusal(error);
  if (badPath) {
    logger.warn(`Refused to ${verb} a ${log.subject} at that path`, logged);
    return badRequest(`Could not ${verb} ${what}: ${badPath}`);
  }
  logger.error(`Failed to ${verb} ${log.subject}`, logged);
  return serverFailure(`Failed to ${verb} document`, error);
}

// ============================================================================
// Resolve
// ============================================================================

/**
 * Resolve a document's path with the operator override, or the 400 that says
 * why it does not resolve (a 500 when the path is not what is wrong). Resolve
 * once and pass the result on: rename and delete take an already-resolved
 * path.
 */
export async function resolveDocumentForRoute(
  ctx: DocumentAccessContext,
  target: DocumentTarget,
  log: DocumentHttpLog,
  verb: string,
): Promise<{ ok: true; resolved: ResolvedPath } | DocumentHttpFailure> {
  try {
    return { ok: true, resolved: await resolveOperatorDocPath(ctx, target) };
  } catch (error) {
    return {
      ok: false,
      response: documentFailure(error, verb, target.filePath, log, {
        filePath: target.filePath,
        scope: target.scope,
        mountPoint: target.mountPoint,
      }),
    };
  }
}

// ============================================================================
// Open
// ============================================================================

/**
 * Open (or create) a document for a route: the opened file, a 404 when a
 * named file is missing, a 400 when a new one cannot be made in the folder
 * named, a 500 on anything else. The route records its own chat_documents row
 * and builds its own response around {@link openedDocumentPayload}.
 */
export async function openDocumentResponse(
  ctx: DocumentAccessContext,
  params: OpenDocumentFileParams,
  log: DocumentHttpLog,
): Promise<{ ok: true; opened: OpenedDocumentFile } | DocumentHttpFailure> {
  try {
    return { ok: true, opened: await openDocumentFile(ctx, params) };
  } catch (error) {
    if (error instanceof DocumentMissingError) {
      // 404 (not 400) so the client can tell a genuinely missing file from a
      // malformed request and surface a friendly toast.
      return { ok: false, response: errorResponse(error.message, 404) };
    }
    const refused = storeRefusalResponse(error, 'create', log);
    if (refused) return { ok: false, response: refused };
    return {
      ok: false,
      response: documentFailure(error, 'open', params.filePath || 'a new document', log, {
        filePath: params.filePath,
        targetFolder: params.targetFolder,
        scope: params.scope,
        mountPoint: params.mountPoint,
      }),
    };
  }
}

/**
 * What a client is told about a document's store: `mountPoint` is the
 * reference it sends back to read, write or reopen the document (the store's
 * id, as the row records it), and `mountPointName` is the name the store
 * carries now, for labels and the address shown in the pane. Both are null
 * outside a document store.
 */
export function documentStoreFields(
  mountPoint: string | null | undefined,
  nameOf: StoreNameLookup,
): { mountPoint: string | null; mountPointName: string | null } {
  return { mountPoint: mountPoint ?? null, mountPointName: nameOf(mountPoint) };
}

/** The `document` both routes answer with for a `chat_documents` row. */
export function chatDocumentPayload(
  doc: Pick<ChatDocument, 'id' | 'filePath' | 'scope' | 'mountPoint' | 'displayTitle'>,
  nameOf: StoreNameLookup,
) {
  return {
    id: doc.id,
    filePath: doc.filePath,
    scope: doc.scope,
    ...documentStoreFields(doc.mountPoint, nameOf),
    displayTitle: doc.displayTitle,
  };
}

/** The body both routes answer an open with, around the route's own `document` row. */
export function openedDocumentPayload<D>(
  opened: OpenedDocumentFile,
  document: D,
): { document: D; content: string; mtime?: number; viewer?: OpenedDocumentFile['viewer'] } {
  return {
    document,
    content: opened.content,
    mtime: opened.mtime,
    ...(opened.viewer ? { viewer: opened.viewer } : {}),
  };
}

// ============================================================================
// Read
// ============================================================================

/**
 * Read a document for the editor: `{ content, mtime }` on success, 400 when
 * the path does not resolve or names no file, 404 when the file is missing,
 * 500 otherwise.
 */
export async function readDocumentResponse(
  ctx: DocumentAccessContext,
  target: DocumentTarget,
  log: DocumentHttpLog,
): Promise<ApiResponse> {
  const resolution = await resolveDocumentForRoute(ctx, target, log, 'read');
  if (!resolution.ok) return resolution.response;

  try {
    // A file Document Mode only views is never read as text: the viewer
    // fetches its bytes from the store itself.
    const viewer = await viewTargetFor(resolution.resolved);
    if (viewer) {
      return successResponse({ content: '', viewer });
    }
    const fileData = await readDocument(resolution.resolved);
    return successResponse({
      content: fileData.content,
      mtime: fileData.mtime,
    });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? (error as NodeJS.ErrnoException).code : undefined;
    if (code === 'ENOENT') {
      // notFound() appends "not found" to its argument, which would produce
      // "File not found: X not found" — use errorResponse so the client sees
      // the same shape as open-document's missing-file response.
      return errorResponse(`File not found: ${target.filePath}`, 404);
    }

    return documentFailure(error, 'read', target.filePath, log, { filePath: target.filePath, scope: target.scope });
  }
}

// ============================================================================
// A store that cannot take the write
// ============================================================================

/**
 * The answer for a `FileOpError` that says in its own sentence what became of the
 * file, or null for any other error. A `VERIFY_FAILED`, where the disk does not hold
 * what it should, is the 500 of its class. A `CONFLICT` has three sources:
 * - the document's store refused a write, create, rename or delete because it
 *   is being converted, is frozen or is an archived character's vault (the document core's
 *   `guardDocumentWrite`, naming the store and the reason);
 * - a rename in a folder-backed store was undone, because the file was saved
 *   again, or another was saved at the new name, while it was under way
 *   (`moveFileOnDisk`);
 * - a save into a hard-linked file was not made, or not undone, because another
 *   program changed the file at the same moment (`writeOverFile`). The sentence
 *   can name the copy that has the old text.
 *
 * A 423 (Locked), not a 409. On these routes a 409 already has a meaning the
 * pane acts on: a save's 409 is "the document changed elsewhere", which makes
 * Document Mode re-read the stored copy, and a rename's is "a file already
 * has that name". No source above is one of those; a 423 reaches the pane
 * as a refusal, and it shows the error's own sentence.
 */
function storeRefusalResponse(error: unknown, action: string, log: DocumentHttpLog): ApiResponse | null {
  if (!(error instanceof FileOpError)) return null;
  if (error.code === 'VERIFY_FAILED') {
    logger.error(`Could not ${action} ${log.subject} and leave the file as it was`, { ...log.fields, error: error.message });
    return refusalResponse(error);
  }
  if (error.code !== 'CONFLICT') return null;
  logger.debug(`Refused to ${action} ${log.subject}`, { ...log.fields, error: error.message });
  return errorResponse(error.message, 423);
}

// ============================================================================
// Write
// ============================================================================

/**
 * Write a document from the editor. A stale mtime ({@link DocumentConflictError})
 * is a 409 telling the user to reload, and so is a held path under
 * `createOnly`, in its own words. A path the store refuses is a 400 with the
 * reason, any other failure a 500 ({@link documentFailure}).
 */
export async function writeDocumentResponse(
  ctx: DocumentAccessContext,
  params: DocumentTarget & { content: string; mtime?: number; createOnly?: boolean },
  log: DocumentHttpLog,
): Promise<{ ok: true; mtime: number; diskRelativePath?: string } | DocumentHttpFailure> {
  try {
    return { ok: true, ...(await writeDocumentFile(ctx, params)) };
  } catch (error) {
    const message = getErrorMessage(error);

    if (error instanceof DocumentReadOnlyError) {
      logger.warn(`Refused an editor write to a read-only ${log.subject}`, { ...log.fields, filePath: params.filePath });
      return { ok: false, response: badRequest(error.message) };
    }

    if (error instanceof DocumentConflictError && params.createOnly) {
      logger.debug(`Create-only write of a ${log.subject} found the name taken`, { ...log.fields, filePath: params.filePath });
      return { ok: false, response: conflict('Something is already at that name; nothing was written.') };
    }

    if (error instanceof DocumentConflictError) {
      logger.warn(`${capitalize(log.subject)} save conflict detected`, {
        ...log.fields,
        filePath: params.filePath,
        error: message,
      });
      return { ok: false, response: conflict('Document changed elsewhere. Reload it and try again.') };
    }

    const refused = storeRefusalResponse(error, 'write', log);
    if (refused) return { ok: false, response: refused };

    return {
      ok: false,
      response: documentFailure(error, 'write', params.filePath, log, {
        filePath: params.filePath,
        scope: params.scope,
        createOnly: params.createOnly === true,
      }),
    };
  }
}

// ============================================================================
// Rename
// ============================================================================

/**
 * Turn the user-typed title into the rename target, or the 400 that rejects
 * it. `unchanged` means the title resolves to the current path — the route
 * answers with the document as it stands and touches nothing.
 */
export function resolveRenameTarget(
  currentFilePath: string,
  newTitle: string,
): { ok: true; newFilePath: string; newDisplayTitle: string; unchanged: boolean } | DocumentHttpFailure {
  const target = computeRenameTarget(currentFilePath, newTitle);
  if (!target.ok) {
    return { ok: false, response: badRequest(target.reason) };
  }
  return {
    ok: true,
    newFilePath: target.newFilePath,
    newDisplayTitle: target.newDisplayTitle,
    unchanged: target.newFilePath === currentFilePath,
  };
}

/**
 * Move the underlying file to its rename target. `resolvedOld` is the source
 * the route already resolved (so it is not resolved twice); the target is
 * resolved here. A taken destination is a 409, a missing source a 404, a
 * folder a 400, a store that cannot rename (`DatabaseStoreError`
 * UNSUPPORTED) or a name the disk will not hold a 400, a store that cannot take
 * it or a file saved over meanwhile a 423 ({@link storeRefusalResponse}),
 * anything else a 500.
 */
export async function renameDocumentResponse(
  ctx: DocumentAccessContext,
  resolvedOld: ResolvedPath,
  params: { scope: DocEditScope; mountPoint?: string; oldFilePath: string; newFilePath: string },
  log: DocumentHttpLog,
): Promise<{ ok: true } | DocumentHttpFailure> {
  const resolution = await resolveDocumentForRoute(
    ctx,
    { scope: params.scope, mountPoint: params.mountPoint, filePath: params.newFilePath },
    log,
    'rename',
  );
  if (!resolution.ok) return resolution;

  try {
    const moved = await renameDocument(resolvedOld, resolution.resolved);
    if (moved.ok) return { ok: true };
    if (moved.reason === 'destination-taken') {
      return { ok: false, response: conflict('A file already exists at that name.') };
    }
    if (moved.reason === 'source-missing') {
      return { ok: false, response: errorResponse(`File not found: ${params.oldFilePath}`, 404) };
    }
    return { ok: false, response: badRequest(`Path is not a file: ${params.oldFilePath}`) };
  } catch (error) {
    if (error instanceof DatabaseStoreError && error.code === 'UNSUPPORTED') {
      return { ok: false, response: badRequest(error.message) };
    }
    const refused = storeRefusalResponse(error, 'rename', log);
    if (refused) return { ok: false, response: refused };
    return {
      ok: false,
      response: documentFailure(error, 'rename', params.oldFilePath, log, {
        from: params.oldFilePath,
        to: params.newFilePath,
        scope: params.scope,
      }),
    };
  }
}

// ============================================================================
// Delete
// ============================================================================

/**
 * Delete the underlying file at an already-resolved path: 404 when there is
 * nothing there, 400 when the path is not a file, 500 on any other failure.
 */
export async function deleteDocumentResponse(
  resolved: ResolvedPath,
  target: DocumentTarget,
  log: DocumentHttpLog,
): Promise<{ ok: true } | DocumentHttpFailure> {
  try {
    const outcome = await deleteDocument(resolved);
    if (outcome === 'not-found') {
      return { ok: false, response: notFound('File') };
    }
    if (outcome === 'not-a-file') {
      return { ok: false, response: badRequest(`Path is not a file: ${target.filePath}`) };
    }
    return { ok: true };
  } catch (error) {
    const refused = storeRefusalResponse(error, 'delete', log);
    if (refused) return { ok: false, response: refused };
    return {
      ok: false,
      response: documentFailure(error, 'delete', target.filePath, log, {
        filePath: target.filePath,
        scope: target.scope,
      }),
    };
  }
}

// ============================================================================
// Recent-documents list
// ============================================================================

/** The identity two chat_documents rows share when they are the same file. */
function documentIdentityKey(doc: Pick<ChatDocument, 'scope' | 'mountPoint' | 'filePath'>): string {
  return `${doc.scope} ${doc.mountPoint ?? ''} ${doc.filePath}`;
}

/**
 * First-seen-wins dedupe by file identity, capped at `limit`. Callers order
 * `docs` the way they want ties to resolve (the chat route puts its own rows
 * first so a file open in both places keeps its "this chat first" placement).
 */
export function dedupeRecentDocuments<T extends Pick<ChatDocument, 'scope' | 'mountPoint' | 'filePath'>>(
  docs: T[],
  limit: number,
): T[] {
  const seen = new Set<string>();
  const ordered: T[] = [];
  for (const doc of docs) {
    const key = documentIdentityKey(doc);
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(doc);
    if (ordered.length >= limit) break;
  }
  return ordered;
}

/**
 * The recent-documents list both pickers read. `currentChatId` is the chat
 * asking (null for the standalone surface): only its rows are "from this
 * chat", and only its active row offers "Continue editing" — an other-chat
 * row is offered as a fresh "Reopen".
 */
export function recentDocumentsResponse(
  docs: ChatDocument[],
  currentChatId: string | null,
  nameOf: StoreNameLookup,
): ApiResponse {
  return successResponse({
    documents: docs.map(doc => {
      const fromCurrentChat = currentChatId !== null && doc.chatId === currentChatId;
      return {
        ...chatDocumentPayload(doc, nameOf),
        chatId: doc.chatId,
        isActive: fromCurrentChat && !!doc.isActive,
        fromCurrentChat,
        updatedAt: doc.updatedAt,
      };
    }),
  });
}
