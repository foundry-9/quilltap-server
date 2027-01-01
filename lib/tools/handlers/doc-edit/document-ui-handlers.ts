/**
 * Document UI tool handlers: doc_open_document, doc_focus.
 *
 * These handlers control the split-panel editor pane in the Salon — opening,
 * closing, and focusing documents in Document Mode. They write to the
 * chat_documents table and return structured responses the frontend interprets
 * to drive the UI.
 *
 * @module tools/handlers/doc-edit/document-ui-handlers
 */

import path from 'path';
import { projectRosterAdmits } from '@/lib/projects/roster-access';
import {
  resolveDocEditPath,
  resolveMountPointRef,
  isTextFile,
  PathResolutionError,
  type DocEditScope,
  type ResolvedPath,
} from '@/lib/doc-edit';
import { docOpenDocumentTargetPath, type DocOpenDocumentInput, type DocOpenDocumentOutput } from '../../doc-open-document-tool';
import type { DocFocusInput } from '../../doc-focus-tool';
import { FileNotFoundError } from '@/lib/doc-edit/path-resolver';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import {
  postLibrarianOpenAnnouncement,
  documentHiddenFromCharacters,
  toLibrarianOpenKind,
} from '@/lib/services/librarian-notifications/writer';
import {
  canonicalOrTyped, ensureDocument, maySpellOneDocument, openDocumentRow, pathTaken, readDocument, recordedPathOf, spellOneDocument, takenByOtherSpelling,
  viewTargetFor, type RecordedPath,
} from '@/lib/documents/core';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import { recordedMountPoint, sameStoreRef } from '@/lib/chat-documents/store-ref';
import { changeOpenDocuments } from '@/lib/chat-documents/document-mode';
import {
  logger,
  type DocEditToolContext,
  applyQtapUriToInput,
  buildReadResolutionContext,
  buildWriteResolutionContext,
  uriForResolvedPath,
  assertCharacterMayRead,
  assertCharacterMayCreateAt,
  resolvePathToCreate,
  resolveActorOrigin,
  publishedMountPoint,
  ownMoveBoundFor,
  openDocumentStanding,
} from './shared';
import { getErrorMessage } from '@/lib/error-utils';
import { toolErrorMessage, toolFailureText } from '@/lib/tool-failure';
import { adviceOf, firstToolHint } from '../../tool-hint';

/**
 * Whether an open document's path and the one a caller typed are two spellings of
 * one file. Asked in the store the row itself names, as the person resolves it: a
 * character is told of the document only if {@link openDocumentStanding} allows it.
 */
async function isTypedOtherwise(document: ChatDocument, typed: string, context: Pick<DocEditToolContext, 'projectId'>): Promise<boolean> {
  if (!maySpellOneDocument(document.filePath, typed)) return false;
  try {
    const { projectId } = context;
    const { mountPointId } = await resolveDocEditPath(document.scope, document.filePath, {
      mountPoint: document.mountPoint ?? undefined, projectId, operatorOverride: true,
    });
    return await spellOneDocument({ mountPointId, projectId }, document.filePath, typed);
  } catch (error) {
    // Its store is gone or could not be read, and whoever asks is told so by its standing.
    logger.debug('doc_focus: an open document could not be compared with the path asked for', {
      chatDocumentId: document.id, error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * Resolve which open document a per-document UI tool (doc_focus) targets. With
 * several documents open at once, the caller names one by file path (optionally
 * narrowed by scope / mount_point); when no path is given we default to the most
 * recently opened document. A path names a document however it is spelled, one
 * spelled the same way first. No target when nothing is open or the named document
 * isn't. A document that is closed to characters counts as not open for a
 * character: the tool's answer names its target. `unchecked` goes with no target
 * and says that one of the open documents, whichever was asked for, could not be
 * checked: to say so only of the one asked for would tell that it is open.
 */
async function resolveOpenDocTarget(
  context: Pick<DocEditToolContext, 'chatId' | 'characterId' | 'projectId' | 'operatorOverride'>,
  selector: { path?: string; scope?: string; mount_point?: string },
): Promise<{ target: ChatDocument | null; unchecked?: true }> {
  const repos = getRepositories();
  const open = await repos.chatDocuments.findOpenForChat(context.chatId);
  const standingOf = async (document: ChatDocument) =>
    context.operatorOverride === true ? 'open' : openDocumentStanding(document, context);
  if (!selector.path) {
    // findOpenForChat is oldest-first, so the last entry is the newest open.
    let unchecked = 0;
    for (const document of [...open].reverse()) {
      const standing = await standingOf(document);
      if (standing === 'open') return { target: document };
      if (standing === 'unchecked') unchecked++;
    }
    if (open.length > 0) logger.debug('doc_focus: no open document may be named to the caller', { chatId: context.chatId, open: open.length, unchecked });
    return { target: null, ...(unchecked > 0 ? { unchecked: true } : {}) };
  }
  // A row records its store by id; the caller names it however it likes (its
  // name, `self`, a name it used to carry). Compare the stores, not the words.
  const wanted = selector.mount_point === undefined
    ? undefined
    : await resolveMountPointRef(selector.mount_point, context.characterId);
  const stores = wanted === undefined ? [] : await repos.docMountPoints.findAll();
  const typed = canonicalOrTyped(selector.path);
  const inScope = open.filter(
    (d) =>
      (selector.scope === undefined || d.scope === selector.scope) &&
      (wanted === undefined || sameStoreRef(d.mountPoint, wanted, stores)),
  );
  const matches = inScope.filter((d) => canonicalOrTyped(d.filePath) === typed);
  for (const document of inScope) {
    if (!matches.includes(document) && await isTypedOtherwise(document, typed, context)) matches.push(document);
  }
  for (const document of matches) if (await standingOf(document) === 'open') return { target: document };
  let unchecked = 0;
  for (const document of open) if (await standingOf(document) === 'unchecked') unchecked++;
  logger.debug('doc_focus: no open document the caller may know of has the path', { chatId: context.chatId, matches: matches.length, unchecked });
  return { target: null, ...(unchecked > 0 ? { unchecked: true } : {}) };
}

/**
 * Whether this turn moved a file to the path that nothing can read there yet:
 * the move lands when the turn is saved (#1111). A file the turn wrote over
 * the one it moved can be read, so it answers false.
 */
async function movedHereUnread(resolved: ResolvedPath, chatId: string): Promise<boolean> {
  if (!(await ownMoveBoundFor(resolved)) || await pathTaken(resolved)) return false;
  logger.debug('doc_open_document: this turn has moved a file to the path; nothing opened or created', {
    chatId,
    relativePath: resolved.relativePath,
    mountPointId: resolved.mountPointId,
  });
  return true;
}

/**
 * Handle doc_open_document: open a document in the split-panel editor.
 * This is a UI tool — it writes to the chat_documents table and returns
 * a structured response that the frontend interprets to open the editor pane.
 */
export async function handleOpenDocument(
  rawInput: DocOpenDocumentInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: unknown; error?: string; formattedText?: string }> {
  // A URI must name a file. A path-less one (`qtap://general`) is refused
  // rather than read as "create": a new blank document is asked for only by
  // omitting both `uri` and `path`.
  if (rawInput.uri && docOpenDocumentTargetPath(rawInput) === null) {
    logger.debug('doc_open_document: refused a URI that names no file', {
      chatId: context.chatId,
      uri: rawInput.uri,
    });
    return {
      success: false,
      error:
        `The URI "${rawInput.uri}" names no file. Give the file's path in the URI to open it, ` +
        'or omit both `uri` and `path` to create a new blank document.',
    };
  }
  const input = applyQtapUriToInput(rawInput);
  const repos = getRepositories();
  // The same default as every other doc tool (#403): a `mount_point` names a
  // store, and a path with neither scope nor store is refused by the resolver
  // as `doc_read_file` would refuse it, never looked for in the project.
  const requestedScope = (input.scope || 'document_store') as DocEditScope;
  if (!input.scope) {
    logger.debug('doc_open_document: no scope given; reading it as document_store', {
      chatId: context.chatId,
      mountPoint: input.mount_point,
      hasPath: !!input.path,
    });
  }
  // What the chat_documents row, the result and the announcement name: the
  // scope the file actually lives in. For an existing file that is the one
  // asked for; a new blank document picks its own (#137).
  let scope = requestedScope;
  const mode = input.mode || 'split';
  const { path: askedPath } = input;
  let filePath: RecordedPath;
  let displayTitle = input.title || 'Untitled document';
  let isNew = false;
  let mtime: number | undefined;
  let docUri: string | undefined;
  // A character_read:false document must not be announced to characters. The
  // read gate already blocks characters from opening one; this covers the
  // operator-override path that bypasses the gate.
  let hiddenFromCharacters = false;
  // What the result and the announcement name — the resolved store, never a
  // reader-relative `self` (bug 256).
  let storeName = input.mount_point;
  // What the chat_documents row records: that store's id, so the document
  // stays open through a rename of the store.
  let recordedStore = recordedMountPoint(requestedScope, null, input.mount_point);
  let mountPointId: string | undefined;

  // A new document at a path the caller names (`create: true`): a write,
  // resolved and guarded as `doc_write_file`'s is, and made through the core's
  // writer. Nothing is read back afterwards — in the job child the write is
  // only buffered. A file already at the path is left alone and opened below.
  // One this same job moved there cannot be read at the path yet, so the call is
  // refused. One the parent finds there when it applies the write is left alone
  // too, and the Librarian says so (`neverReplace`, #1111).
  let createdAtPath: RecordedPath | null = null;
  if (askedPath && input.create === true) {
    try {
      const resolved = await resolvePathToCreate(
        requestedScope,
        askedPath,
        await buildWriteResolutionContext({ mount_point: input.mount_point }, context),
      );
      // By the name alone, so before the gate: a closed file is not told from a missing one.
      if (!isTextFile(resolved.relativePath)) {
        return { success: false, error: `A new document must be a text file, such as a .md file: ${askedPath}` };
      }
      // character_write:false, a peer's vault, an owner-managed file → refused.
      await assertCharacterMayCreateAt(resolved, context);
      if (await movedHereUnread(resolved, context.chatId)) {
        return {
          success: false,
          error:
            `You have already moved a file to ${askedPath} this turn, so no new document was created. ` +
            'The moved file can be opened at that path once this turn is over.',
        };
      }
      // Asked before there is anything to lose: a read that fails leaves no document nobody was told of.
      const madeAt = await recordedPathOf(resolved);
      const ensured = await ensureDocument(resolved, { neverReplace: true });
      if (ensured.created) {
        createdAtPath = madeAt;
        isNew = true;
        mtime = ensured.mtime;
        storeName = publishedMountPoint(resolved, input.mount_point);
        recordedStore = recordedMountPoint(requestedScope, resolved, input.mount_point);
        ({ mountPointId } = resolved);
        docUri = await uriForResolvedPath({ ...resolved, relativePath: createdAtPath });
        if (!input.title) {
          displayTitle = path.basename(createdAtPath);
        }
        logger.debug('doc_open_document: created a new document at the path given', {
          chatId: context.chatId,
          filePath: createdAtPath,
          scope: requestedScope,
          mountPoint: storeName,
        });
      } else {
        // Nothing can be opened by a name an upload has in another spelling.
        const taken = await takenByOtherSpelling(resolved);
        if (taken) return { success: false, error: taken };
        logger.debug('doc_open_document: create asked for a path that is taken; opening what is there', {
          chatId: context.chatId,
          filePath: askedPath,
          scope: requestedScope,
        });
      }
    } catch (error) {
      if (error instanceof PathResolutionError) {
        return { success: false, error: error.message + adviceOf(error, context.offer) };
      }
      const errorMsg = toolErrorMessage(error);
      logger.debug('doc_open_document: could not create a document at the path given', {
        chatId: context.chatId,
        filePath: askedPath,
        error: getErrorMessage(error),
      });
      return { success: false, error: `Failed to create the document: ${errorMsg}` };
    }
  }

  if (createdAtPath !== null) {
    // Made above; there is nothing more to resolve.
    filePath = createdAtPath;
  } else if (askedPath) {
    // Opening an existing file — resolve the path to verify it exists.
    // Treated as a read so peer vaults are reachable when the chat's
    // cross-character read flag is enabled.
    let resolved: ResolvedPath | undefined;
    try {
      resolved = await resolveDocEditPath(requestedScope, askedPath, await buildReadResolutionContext({ mount_point: input.mount_point }, context));
      // character_read:false → not-found for characters (operator unaffected).
      await assertCharacterMayRead(resolved, context);
      hiddenFromCharacters = await documentHiddenFromCharacters(resolved.mountPointId, resolved.relativePath);
      storeName = publishedMountPoint(resolved, input.mount_point);
      recordedStore = recordedMountPoint(requestedScope, resolved, input.mount_point);
      ({ mountPointId } = resolved);
      // The store's own spelling, whatever was typed: one document, one open row.
      filePath = await recordedPathOf(resolved);
      docUri = await uriForResolvedPath({ ...resolved, relativePath: filePath });
      // Open what the operator's Document Mode would open: a file it only
      // views (an image, a PDF) by its view target, anything else — an
      // uploaded text blob included — by reading it through the core.
      const viewer = await viewTargetFor(resolved);
      if (viewer) {
        mtime = Date.parse(viewer.updatedAt);
      } else {
        ({ mtime } = await readDocument(resolved));
      }
      // Use filename as display title if not provided
      if (!input.title) {
        displayTitle = path.basename(filePath);
      }
    } catch (error) {
      // A closed file gets the answer a missing one does, below.
      if (error instanceof PathResolutionError && !(error instanceof FileNotFoundError)) {
        return { success: false, error: error.message + adviceOf(error, context.offer) };
      }
      // Not missing, only not there yet; `create: true` would be refused.
      if (resolved && await movedHereUnread(resolved, context.chatId)) {
        return {
          success: false,
          error:
            `You have moved a file to ${askedPath} this turn, and the move is not saved yet. ` +
            'The moved file can be opened at that path once this turn is over.',
        };
      }
      return {
        success: false,
        error:
          `File not found: ${askedPath}.` +
          firstToolHint(context.offer, [
            ['doc_list_files', ' Check the path and the store with doc_list_files.'],
            ['list_documents', ' Check the path and the store with list_documents.'],
          ]) +
          ' To start a new document at this path instead, call again with `create: true`.',
      };
    }
  } else {
    // Creating a new blank document
    isNew = true;
    const uuid = crypto.randomUUID();
    const blankPath = `${uuid}.md`;

    // Determine save location based on project context: the project's store
    // when the roster admits the character, otherwise the `general` scope,
    // which is the Quilltap General store (#402) — never a loose file on disk.
    const targetScope =
      context.projectId && (await projectRosterAdmits(context.projectId, context.characterId))
        ? 'project'
        : 'general';
    try {
      const resolved = await resolveDocEditPath(targetScope as DocEditScope, blankPath, {
        projectId: context.projectId,
        characterId: context.characterId,
      });
      filePath = await recordedPathOf(resolved);
      // Create the blank file through the core's writer — a database store
      // gets a document row and every store its refresh, never raw `fs`.
      const ensured = await ensureDocument(resolved, { neverReplace: true });
      if (!ensured.created) {
        return { success: false, error: `Failed to create blank document: ${blankPath} already exists` };
      }
      mtime = ensured.mtime;
      docUri = await uriForResolvedPath(resolved);
      // Record where it was made, not where the call asked: the caller's
      // scope and mount_point play no part in choosing the location (#137).
      scope = targetScope;
      storeName = publishedMountPoint(resolved, undefined);
      recordedStore = recordedMountPoint(targetScope, resolved);
      ({ mountPointId } = resolved);
      logger.debug('doc_open_document: created a blank document', {
        chatId: context.chatId,
        filePath,
        requestedScope,
        scope,
        mountPoint: storeName,
      });
    } catch (error) {
      const errorMsg = toolFailureText(error, 'doc_open_document');
      return { success: false, error: `Failed to create blank document: ${errorMsg}` };
    }
  }

  // Update the chat_documents table
  try {
    // The row and the chat's mode as one change to the windows that show the chat.
    await changeOpenDocuments(async () => {
      await openDocumentRow(context.chatId, { filePath, scope, mountPoint: recordedStore, mountPointId, displayTitle }, repos);
      const updated = await repos.chats.update(context.chatId, {
        documentMode: mode,
      } as Record<string, unknown>);
      // Undefined is a write the job child buffers.
      if (updated === null) throw new Error('the chat is no longer there');
    });
  } catch (error) {
    const errorMsg = toolErrorMessage(error);
    logger.error('Failed to persist document association', {
      chatId: context.chatId,
      filePath,
      error: getErrorMessage(error),
    });
    return { success: false, error: `Failed to open document: ${errorMsg}` };
  }

  const result: DocOpenDocumentOutput = {
    success: true,
    filePath,
    uri: docUri,
    scope,
    mountPoint: storeName,
    displayTitle,
    mode,
    isNew,
    mtime,
  };

  logger.info('Opened document in Document Mode', {
    chatId: context.chatId,
    filePath,
    scope,
    mode,
    isNew,
  });

  // Post a Librarian announcement attributing the open to the invoking character, so everyone
  // in the chat sees who opened the document. Errors never propagate — they're swallowed inside
  // the writer — and `resolveActorOrigin` falls back to user attribution when it can't name a
  // character.
  await postLibrarianOpenAnnouncement({
    chatId: context.chatId,
    displayTitle,
    filePath,
    scope,
    mountPoint: storeName,
    isNew,
    origin: toLibrarianOpenKind(await resolveActorOrigin(context)),
    hiddenFromCharacters,
  });

  return {
    success: true,
    result,
    formattedText: isNew
      ? `Created and opened new document "${displayTitle}" in ${mode} mode.`
      : `Opened document "${displayTitle}" (${filePath}) in ${mode} mode.`,
  };
}

/**
 * Handle doc_focus: focus the user's attention on a location in the open document.
 * Scrolls to anchor, highlight, or line number. Can also clear focus.
 */
export function handleDocFocus(
  input: DocFocusInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: unknown; error?: string; formattedText?: string }> {
  return withStrictRepositoryFailures(() => focusDocument(input, context));
}

async function focusDocument(
  input: DocFocusInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: unknown; error?: string; formattedText?: string }> {
  // Resolve which open document this focus targets so the client scrolls the
  // correct pane when several are open. Pass the identity through in the result.
  const { target, unchecked } = await resolveOpenDocTarget(context, {
    path: input.path,
    scope: input.scope,
    mount_point: input.mount_point,
  });

  const targetIdentity = target
    ? {
        chatDocumentId: target.id,
        filePath: target.filePath,
        scope: target.scope,
        mountPoint: target.mountPoint,
      }
    : {};

  // If clear_focus is true, return immediately (best-effort identity so the
  // matching pane clears; harmless if nothing is open).
  if (input.clear_focus) {
    return { success: true, result: { success: true, clear_focus: true, ...targetIdentity } };
  }

  // If no document matches, return error.
  if (!target) {
    if (unchecked) {
      return {
        success: false,
        error: `${input.path ? `No open document that could be checked matches "${input.path}".` : 'No open document could be focused.'} Some of the documents open in Document Mode could not be checked just now; try again later.`,
      };
    }
    return {
      success: false,
      error: input.path
        ? `No open document matches "${input.path}".`
        : 'No document is open in Document Mode.',
    };
  }

  // Otherwise return success with the params passed through.
  return {
    success: true,
    result: {
      success: true,
      ...targetIdentity,
      anchor: input.anchor,
      highlight: input.highlight,
      line: input.line,
    },
  };
}
