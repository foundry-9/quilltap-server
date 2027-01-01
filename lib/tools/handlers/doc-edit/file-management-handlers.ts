/**
 * File management tool handlers for the doc-edit handler group.
 *
 * Covers: doc_move_file, doc_copy_file, doc_delete_file, doc_create_folder,
 * doc_delete_folder, doc_move_folder — plus the sync and resolution helpers
 * they share internally.
 *
 * @module tools/handlers/doc-edit/file-management-handlers
 */

import path from 'path';
import fs from 'fs/promises';
import {
  resolveDocEditPath,
  assertDiskEntryInStore,
  deleteResolvedFile,
  moveResolvedFolder,
  isTextFile,
  parseQtapUri,
  PathResolutionError,
  type DocEditScope,
  type ResolvedPath,
} from '@/lib/doc-edit';
import { FileNotFoundError } from '@/lib/doc-edit/path-resolver';
import type { DocMoveFileInput, DocMoveFileOutput } from '../../doc-move-file-tool';
import type { DocCopyFileInput, DocCopyFileOutput } from '../../doc-copy-file-tool';
import type { DocDeleteFileInput, DocDeleteFileOutput } from '../../doc-delete-file-tool';
import type { DocCreateFolderInput, DocCreateFolderOutput } from '../../doc-create-folder-tool';
import type { DocDeleteFolderInput, DocDeleteFolderOutput } from '../../doc-delete-folder-tool';
import type { DocMoveFolderInput, DocMoveFolderOutput } from '../../doc-move-folder-tool';
import { getRepositories } from '@/lib/repositories/factory';
import {
  databaseDocumentExists,
  createDatabaseFolder,
  deleteDatabaseFolder,
  moveDatabaseFolder,
} from '@/lib/mount-index/database-store';
import { createFolder, deleteFolder, folderExists, moveFolder } from '@/lib/mount-index/folder-ops';
import { closingPolicyOf } from '@/lib/mount-index/file-ops';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import {
  postLibrarianDeleteAnnouncement,
  postLibrarianFolderCreatedAnnouncement,
  postLibrarianFolderDeletedAnnouncement,
  postLibrarianMoveAnnouncement,
  postLibrarianCopyAnnouncement,
  documentHiddenFromCharacters,
} from '@/lib/services/librarian-notifications/writer';
import {
  assertMissingNotUnreachable,
  readDocument,
  createDocument,
  statDocument,
  uploadedFileAt,
  pathTaken,
  pictureWithoutText,
  renameDocument,
  deleteDocument,
  openDocumentsBeforeMove,
  sweepChatDocumentsAfterDelete,
  sweepChatDocumentsAfterMove,
  sweepChatDocumentsAfterFolderMove,
} from '@/lib/documents/core';
import { beforeDocumentDelete } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { fileHiddenAtNewPath, textHiddenAtNewPath } from '@/lib/services/librarian-notifications/hidden-at-new-path';
import {
  logger,
  type DocEditToolContext,
  applyQtapUriToInput,
  buildReadResolutionContext,
  buildWriteResolutionContext,
  resolveActorOrigin,
  uriForResolvedPath,
  assertCharacterMayRead,
  assertCharacterMayWrite,
  assertCharacterMayCreateAt,
  assertCharacterMayMoveFolder,
  folderHoldsProtectedFile,
  resolvePathToCreate,
  isFileClosedToCharacter,
  assertPeerVaultCoreClosedToWrites,
  publishedMountPoint,
  ownMoveBoundFor,
  answerFileNotFound,
  assertSomethingAt,
  isNothingThere,
  isSomethingAt,
  leadsIntoDisguises,
} from './shared';
import { getErrorMessage } from '@/lib/error-utils';
import { toolErrorMessage, toolFailureText } from '@/lib/tool-failure';
import { firstToolHint, toolHint } from '../../tool-hint';

// --- doc_move_file ---

export async function handleMoveFile(
  rawInput: DocMoveFileInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocMoveFileOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` (or `uri`) for the source is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;

  // Resolve source path
  const writeContext = await buildWriteResolutionContext(input, context);
  const resolvedSource = await resolveDocEditPath(scope, input.path, writeContext);

  // A move removes the source path — gate it by character_write. The
  // destination is asked about last: what is wrong with the source is said
  // first, or a move that could never be made would tell what is there.
  await assertCharacterMayWrite(resolvedSource, context);
  await assertSomethingAt(resolvedSource);
  const sourceIsFolder = () => {
    logger.debug('doc_move_file: refused a folder', {
      mountPointId: resolvedSource.mountPointId,
      from: resolvedSource.relativePath,
    });
    // Name only tools a model is offered: doc_move_folder is not one
    // (#1124), and a turn that allows no deletions has no
    // doc_delete_folder (#1133).
    return {
      success: false,
      error:
        `Path is a folder, not a file: ${input.path}. doc_move_file moves files only; nothing was moved. ` +
        `To rename or move a folder, move each file in it to the new folder path with doc_move_file ` +
        `(parent folders are created). The old folder then stays behind empty, unless you have a tool to delete it.`,
    };
  };
  if ((await statDocument(resolvedSource)) === 'folder') return sourceIsFolder();
  const resolvedDest = await resolvePathToCreate(scope, input.new_path, writeContext);
  await assertCharacterMayCreateAt(resolvedDest, context);

  // Capture the source's read-policy before the move relocates its link, so a
  // character_read:false document isn't announced to characters (operator path).
  // The new path can close it too.
  const hiddenFromCharacters = await documentHiddenFromCharacters(
    resolvedSource.mountPointId,
    resolvedSource.relativePath,
  ) || await fileHiddenAtNewPath(resolvedSource, resolvedDest);

  const destinationTaken = {
    success: false,
    error: `Destination already exists: ${input.new_path}. Move will not overwrite existing files.`,
  };
  // A file this turn has already moved to the path is not to be seen there yet
  // (#1114): two moves to one path would leave the second unmade.
  if (await ownMoveBoundFor(resolvedDest, resolvedSource)) {
    logger.debug('doc_move_file: this turn has already moved another file to the destination', {
      mountPointId: resolvedDest.mountPointId,
      from: resolvedSource.relativePath,
      to: resolvedDest.relativePath,
    });
    return destinationTaken;
  }

  // Where the store's open documents are, asked before the move: one open by a
  // path through a linked folder follows its file too (#1141).
  const openAt = {
    scope,
    mountPoint: publishedMountPoint(resolvedSource, input.mount_point),
    mountPointId: resolvedSource.mountPointId,
  };
  const before = await openDocumentsBeforeMove(
    { ...openAt, filePath: resolvedSource.relativePath },
    { chatId: context.chatId },
  );

  // The core checks the source and the destination, moves the link row or
  // the file, and refreshes a moved file on disk.
  const moved = await renameDocument(resolvedSource, resolvedDest);
  if (!moved.ok) {
    switch (moved.reason) {
      case 'source-missing':
        return answerFileNotFound(resolvedSource);
      case 'source-not-a-file':
        return sourceIsFolder();
      case 'destination-taken':
        return destinationTaken;
    }
  }

  // Keep any chat's Document Mode pointer on the file, under the store name
  // the rows were recorded with (never a caller's `self`, bug 256) and by the
  // canonical paths: a row holds the path the store holds, not the spelling
  // this call happened to type.
  await sweepChatDocumentsAfterMove({
    ...openAt,
    oldFilePath: resolvedSource.relativePath,
    newFilePath: resolvedDest.relativePath,
    before,
  }, { logFields: { chatId: context.chatId } });

  logger.info('Moved document', {
    from: input.path,
    to: input.new_path,
    scope,
    mountType: resolvedSource.mountType,
  });

  const movedUri = await uriForResolvedPath(resolvedDest);
  await postLibrarianMoveAnnouncement({
    chatId: context.chatId,
    oldDisplayTitle: path.basename(input.path),
    newDisplayTitle: path.basename(input.new_path),
    oldUri: await uriForResolvedPath(resolvedSource),
    newUri: movedUri,
    scope: scope as 'project' | 'document_store' | 'general',
    mountPoint: publishedMountPoint(resolvedSource, input.mount_point),
    origin: await resolveActorOrigin(context),
    isFolder: false,
    hiddenFromCharacters,
  });

  const result: DocMoveFileOutput = {
    success: true,
    old_path: input.path,
    new_path: input.new_path,
    uri: movedUri,
  };

  return {
    success: true,
    result,
    formattedText: `Moved: ${input.path} → ${input.new_path}`,
  };
}

// --- doc_copy_file ---

/**
 * Given a resolved destination and the source basename, decide whether the
 * destination points at an existing directory. If it does, the file should
 * be copied into that directory under its source filename. Otherwise the
 * resolved path is treated as the final file path (parent dirs auto-created).
 *
 * Returns the final relative path to use for the destination write.
 */
async function resolveCopyDestination(
  resolvedDest: ResolvedPath,
  destRelInput: string,
  sourceBasename: string
): Promise<string> {
  const normalised = destRelInput.trim();
  if (normalised === '' || normalised === '.' || normalised === '/' || normalised === './') {
    return sourceBasename;
  }

  // Detect directory at the resolved destination.
  if ((await statDocument(resolvedDest)) === 'folder') {
    // Use posix join so the stored relative path stays forward-slash style,
    // matching the rest of the doc-edit layer.
    const joined = path.posix.join(resolvedDest.relativePath.split(path.sep).join('/'), sourceBasename);
    return joined;
  }

  return resolvedDest.relativePath;
}

export async function handleCopyFile(
  rawInput: DocCopyFileInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocCopyFileOutput; error?: string; formattedText?: string }> {
  // A qtap:// source_uri/dest_uri supersedes the mount_point/path pair. Copy is
  // a document-store-only operation, so reject project/general scopes.
  let sourceMountPoint = rawInput.source_mount_point;
  let sourcePath = rawInput.source_path;
  let destMountPoint = rawInput.dest_mount_point;
  let destPath = rawInput.dest_path;
  if (rawInput.source_uri) {
    const p = parseQtapUri(rawInput.source_uri);
    if (p.scope !== 'document_store') {
      return { success: false, error: 'doc_copy_file addresses document stores only; source_uri must name a store (or "self").' };
    }
    sourceMountPoint = p.mountPoint;
    sourcePath = p.path;
  }
  if (rawInput.dest_uri) {
    const p = parseQtapUri(rawInput.dest_uri);
    if (p.scope !== 'document_store') {
      return { success: false, error: 'doc_copy_file addresses document stores only; dest_uri must name a store (or "self").' };
    }
    destMountPoint = p.mountPoint;
    destPath = p.path;
  }
  if (!sourceMountPoint || typeof sourcePath !== 'string') {
    return { success: false, error: 'Provide source_uri, or both source_mount_point and source_path.' };
  }
  if (!destMountPoint || typeof destPath !== 'string') {
    return { success: false, error: 'Provide dest_uri, or both dest_mount_point and dest_path.' };
  }

  // Text-only guard, to mirror doc_write_file / doc_read_file semantics.
  if (!isTextFile(sourcePath)) {
    logger.debug('doc_copy_file: refused a source that is not a text file', { sourceMountPoint, sourcePath });
    return {
      success: false,
      error: `doc_copy_file copies text files only, and ${sourcePath} is not a text file. Nothing was copied.`,
    };
  }

  // Resolve source (read context — peer vaults may be readable in shared chats)
  // and destination (write context — peer vaults are never writable).
  const readContext = await buildReadResolutionContext(
    { mount_point: sourceMountPoint },
    context
  );
  const writeContext = await buildWriteResolutionContext(
    { mount_point: destMountPoint },
    context
  );

  const resolvedSource = await resolveDocEditPath('document_store', sourcePath, readContext);
  // You can't copy what you can't read — gate the source by character_read.
  await assertCharacterMayRead(resolvedSource, context);
  await assertSomethingAt(resolvedSource);

  // Initial destination resolve is against the raw dest_path; we re-resolve
  // below once we know whether to append the source basename.
  const destRelInput = destPath ?? '';
  const initialDestRel = destRelInput.trim() === '' || destRelInput.trim() === '/' ? '.' : destRelInput;
  const initialResolvedDest = await resolvePathToCreate('document_store', initialDestRel, writeContext);

  // Same-store guard: compare by mountPointId, which is the authoritative
  // identifier after lookup collapses name-vs-id inputs.
  if (
    resolvedSource.mountPointId &&
    initialResolvedDest.mountPointId &&
    resolvedSource.mountPointId === initialResolvedDest.mountPointId
  ) {
    return {
      success: false,
      error: `doc_copy_file requires source and destination to be different document stores. Both resolved to "${resolvedSource.mountPointName ?? resolvedSource.mountPointId}".`,
    };
  }

  // The source is read before anything is said of the destination: a copy that
  // could never be made must not tell what is there.
  // The source must be a file (an upload counts — readDocument reads it).
  if ((await statDocument(resolvedSource)) === 'folder') {
    return { success: false, error: `Source path is a folder, not a file: ${sourcePath}.` };
  }

  // The copy is made from the text, so a source that does not decode is
  // refused: its copy would be a damaged one.
  let content: string;
  try {
    const source = await readDocument(resolvedSource);
    if (source.notUtf8) {
      logger.debug('doc_copy_file: the source is not valid UTF-8', { path: sourcePath });
      return { success: false, error: `Source file is not saved as UTF-8 text, so it cannot be copied without damaging it: ${sourcePath}` };
    }
    if (source.source === 'blob-text') {
      logger.info('doc_copy_file: refused to copy the text derived from a file kept as a picture', { path: sourcePath });
      return { success: false, error: `Source file is kept as a picture, so it cannot be copied as text: ${sourcePath}. The text shown for it is its record or description, not the file itself.` };
    }
    content = source.content;
  } catch (error) {
    if (isNothingThere(error)) {
      // A picture with nothing to read is there all the same (#1096).
      if (await pictureWithoutText(resolvedSource)) {
        logger.info('doc_copy_file: refused to copy a file kept as a picture, which has no text', { path: sourcePath });
        return { success: false, error: `Source file is kept as a picture, so it cannot be copied as text: ${sourcePath}.` };
      }
      return answerFileNotFound(resolvedSource);
    }
    throw error;
  }

  const sourceBasename = path.posix.basename(sourcePath.split(path.sep).join('/'));
  const finalDestRel = await resolveCopyDestination(initialResolvedDest, destRelInput, sourceBasename);

  // Re-resolve with the final relative path so downstream existence checks,
  // reindex, and write all see the true destination.
  const resolvedDest = await resolvePathToCreate('document_store', finalDestRel, writeContext);
  // Gate the destination by what may be written there (no-op when it is free).
  await assertCharacterMayCreateAt(resolvedDest, context);

  // Refuse to overwrite — match doc_move_file semantics. A folder gets its
  // own answer; anything else that holds the path (a document, or an uploaded
  // blob, which is no document) is the core's `pathTaken` to say.
  if ((await statDocument(resolvedDest)) === 'folder') {
    return {
      success: false,
      error: `Destination path ${finalDestRel} resolves to a folder, not a file location.`,
    };
  }
  const destinationTaken = {
    success: false,
    error: `Destination already exists: ${finalDestRel}. Copy will not overwrite existing files; delete it first if you want to replace it.`,
  };
  if (await pathTaken(resolvedDest) || await ownMoveBoundFor(resolvedDest)) {
    logger.debug('doc_copy_file: destination taken', {
      mountPointId: resolvedDest.mountPointId,
      relativePath: resolvedDest.relativePath,
    });
    return destinationTaken;
  }

  // The core creates parent folders (disk) or folder rows (database), then
  // refreshes the destination store. The write is create-only: a file that
  // took the path after the check above is kept (#1101). In the job child a
  // database store's write is only buffered; the parent keeps such a file too,
  // even one this same job put there (`neverReplace`), and has the Librarian
  // say the copy was not saved, an empty file's included.
  // What closes the source to characters closes the copy, whatever its name.
  const closedAs = resolvedSource.mountPointId
    ? await closingPolicyOf(resolvedSource.mountPointId, resolvedSource.relativePath, resolvedDest.relativePath) : undefined;
  const made = await createDocument(resolvedDest, content, { neverReplace: true, closedAs });
  if (!made.created) {
    logger.info('doc_copy_file refused to copy to a path taken while the copy was being made', {
      mountPointId: resolvedDest.mountPointId,
      relativePath: resolvedDest.relativePath,
    });
    return destinationTaken;
  }
  const { mtime } = made;

  logger.info('Copied document', {
    source_mount_point: resolvedSource.mountPointName,
    source_path: sourcePath,
    dest_mount_point: resolvedDest.mountPointName,
    dest_path: finalDestRel,
    bytes: content.length,
  });

  const copiedUri = await uriForResolvedPath(resolvedDest);
  await postLibrarianCopyAnnouncement({
    chatId: context.chatId,
    sourceDisplayTitle: sourceBasename,
    destDisplayTitle: path.posix.basename(finalDestRel),
    sourceMountPoint: resolvedSource.mountPointName ?? sourceMountPoint,
    destMountPoint: resolvedDest.mountPointName ?? destMountPoint,
    sourceUri: await uriForResolvedPath(resolvedSource),
    destUri: copiedUri,
    origin: await resolveActorOrigin(context),
    // Gate by the source's read-policy: a character_read:false source must not
    // be named in an announcement to characters (operator path). Nor must a copy
    // that its new name or folder closes.
    hiddenFromCharacters: await documentHiddenFromCharacters(
      resolvedSource.mountPointId,
      resolvedSource.relativePath,
    ) || textHiddenAtNewPath(content, resolvedDest),
  });

  const result: DocCopyFileOutput = {
    success: true,
    source_mount_point: resolvedSource.mountPointName ?? sourceMountPoint,
    source_path: sourcePath,
    dest_mount_point: resolvedDest.mountPointName ?? destMountPoint,
    dest_path: finalDestRel,
    uri: copiedUri,
    mtime,
  };

  return {
    success: true,
    result,
    formattedText: `Copied: ${resolvedSource.mountPointName ?? sourceMountPoint}:${sourcePath} → ${resolvedDest.mountPointName ?? destMountPoint}:${finalDestRel}`,
  };
}

// --- doc_delete_file ---

export async function handleDeleteFile(
  rawInput: DocDeleteFileInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocDeleteFileOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolveDocEditPath(scope, input.path, await buildWriteResolutionContext(input, context));
  await assertCharacterMayWrite(resolved, context);

  // Capture the read-policy before the delete removes the link row, so a
  // character_read:false document isn't announced to characters (operator path),
  // and where the file is open.
  const { hiddenFromCharacters, closeDocuments } = await beforeDocumentDelete({
    scope,
    mountPoint: publishedMountPoint(resolved, input.mount_point),
    mountPointId: resolved.mountPointId,
    relativePath: resolved.relativePath,
  }, { actingChatId: context.chatId, origin: () => resolveActorOrigin(context) });

  const outcome = await deleteDocument(resolved, { deletedBy: await resolveActorOrigin(context) });
  if (outcome === 'not-found') return answerFileNotFound(resolved);
  if (outcome === 'not-a-file') {
    return { success: false, error: `Path is a folder, not a file: ${input.path}. doc_delete_file deletes files only; nothing was deleted.` };
  }

  logger.info('Deleted document', { path: input.path, scope, mountType: resolved.mountType });
  await closeDocuments();

  await postLibrarianDeleteAnnouncement({
    chatId: context.chatId,
    displayTitle: path.basename(input.path),
    filePath: input.path,
    scope: scope as 'project' | 'document_store' | 'general',
    mountPoint: publishedMountPoint(resolved, input.mount_point),
    origin: await resolveActorOrigin(context),
    hiddenFromCharacters,
  });

  // In a folder-backed store the file on disk may have had the path of an upload,
  // which a delete by path leaves alone: the path is not empty. The file has gone, so
  // a failure to find out does not make the delete one that failed.
  const uploadKept = resolved.mountType !== 'database' && (await uploadedFileAt(resolved).catch((error: unknown) => {
    logger.warn('doc_delete_file: could not tell whether an uploaded file has the path too', {
      path: input.path, mountPointId: resolved.mountPointId, error: getErrorMessage(error),
    });
    return null;
  })) !== null;
  if (uploadKept) logger.debug('doc_delete_file: an uploaded file has the path too and is still there', { path: input.path, mountPointId: resolved.mountPointId });

  const result: DocDeleteFileOutput = {
    success: true,
    path: input.path,
    uri: await uriForResolvedPath(resolved),
    ...(uploadKept ? { upload_kept: true as const } : {}),
  };

  return {
    success: true,
    result,
    formattedText: `Deleted file: ${input.path}${uploadKept
      ? '. A different, uploaded file has the same path and is still there; delete the path again to remove that one too.' : ''}`,
  };
}

// --- doc_create_folder ---

export async function handleCreateFolder(
  rawInput: DocCreateFolderInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocCreateFolderOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolvePathToCreate(scope, input.path, await buildWriteResolutionContext(input, context));
  // No folder is made inside another character's core, nor at or below a file the
  // character may not change: the store would refuse it by naming that file.
  await assertCharacterMayCreateAt(resolved, context, 'folder');

  // Database-backed mounts: create explicit folder rows
  if (resolved.mountType === 'database' && resolved.mountPointId) {
    try {
      await createDatabaseFolder(resolved.mountPointId, resolved.relativePath);
      logger.info('Created database folder', { path: input.path, scope });
      await postLibrarianFolderCreatedAnnouncement({
        chatId: context.chatId,
        folderPath: input.path,
        scope: scope as 'project' | 'document_store' | 'general',
        mountPoint: publishedMountPoint(resolved, input.mount_point),
        origin: await resolveActorOrigin(context),
        hiddenFromCharacters: leadsIntoDisguises(resolved),
      });
      return {
        success: true,
        result: { success: true, path: input.path, uri: await uriForResolvedPath(resolved) },
        formattedText: `Created folder: ${input.path}`,
      };
    } catch (error) {
      const errorMsg = toolFailureText(error, 'handleCreateFolder');
      return { success: false, error: errorMsg };
    }
  }

  if (resolved.mountPointId) {
    // A folder-backed store: through the store's folder door, which refuses a
    // store whose folder is not there rather than `mkdir -p` it onto the boot
    // disk.
    try {
      await createFolder({ mountPointId: resolved.mountPointId, relativePath: resolved.relativePath });
    } catch (error) {
      const errorMsg = toolErrorMessage(error);
      logger.debug('doc_create_folder refused by the store', { path: input.path, scope, error: getErrorMessage(error) });
      return { success: false, error: errorMsg };
    }
  } else {
    // A project's legacy directory, in no store: create it (recursive, idempotent).
    await fs.mkdir(resolved.absolutePath, { recursive: true });
  }

  logger.info('Created folder', {
    path: input.path,
    scope,
  });

  await postLibrarianFolderCreatedAnnouncement({
    chatId: context.chatId,
    folderPath: input.path,
    scope: scope as 'project' | 'document_store' | 'general',
    mountPoint: publishedMountPoint(resolved, input.mount_point),
    origin: await resolveActorOrigin(context),
    hiddenFromCharacters: leadsIntoDisguises(resolved),
  });

  const result: DocCreateFolderOutput = {
    success: true,
    path: input.path,
    uri: await uriForResolvedPath(resolved),
  };

  return {
    success: true,
    result,
    formattedText: `Created folder: ${input.path}`,
  };
}

/**
 * The place of a path given as a folder, or null when it is in `Disguises/` or
 * leads there: the resolver answers a character with a missing file's words, and
 * a folder tool has its own for a folder that is not there.
 */
async function resolveFolderOrNothing(...args: Parameters<typeof resolveDocEditPath>): Promise<ResolvedPath | null> {
  try {
    return await resolveDocEditPath(...args);
  } catch (error) {
    if (!(error instanceof FileNotFoundError)) throw error;
    logger.debug('A path given as a folder is closed to the caller; answered as missing', { scope: args[0] });
    return null;
  }
}

/**
 * Whether a path given as a folder is, to the caller, one where nothing is: truly
 * nothing, or a file closed to characters. Asked in one place, before anything
 * else is looked up, so the two get the same answer whatever else is wrong with
 * the call. A project's legacy directory is in no store and closes nothing.
 *
 * @throws FileOpError `CONFLICT` when the store's own folder is not there
 */
async function isNothingToCaller(resolved: ResolvedPath, context: DocEditToolContext): Promise<boolean> {
  if (!resolved.mountPointId) return false;
  const nothing = await isFileClosedToCharacter(resolved, context)
    // A link at the end of the path is there even when it leads nowhere.
    || !(resolved.entryPath !== undefined || await isSomethingAt(resolved)
      || await folderExists({ mountPointId: resolved.mountPointId, relativePath: resolved.relativePath }));
  if (nothing) {
    await assertMissingNotUnreachable(resolved);
    logger.debug('No folder at the path for this caller', { mountPointId: resolved.mountPointId, relativePath: resolved.relativePath });
  }
  return nothing;
}

// --- doc_delete_folder ---

export async function handleDeleteFolder(
  rawInput: DocDeleteFolderInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocDeleteFolderOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolveFolderOrNothing(scope, input.path, await buildWriteResolutionContext(input, context));
  if (resolved) await assertPeerVaultCoreClosedToWrites(resolved, context, 'folder');
  // A file closed to characters is no folder and no file to them.
  if (!resolved || await isNothingToCaller(resolved, context)) {
    return { success: false, error: `Folder not found: ${input.path}` };
  }
  const seeContents = () => firstToolHint(context.offer, [
    ['doc_list_files', ' Use doc_list_files to see the contents.'],
    ['list_documents', ' Use list_documents to see the contents.'],
  ]);
  const notEmpty = () => ({
    success: false,
    error: `Folder is not empty: ${input.path}. Only empty folders can be deleted.${seeContents()}`,
    formattedText: `Error: Folder "${input.path}" is not empty. Only empty folders can be deleted.`,
  });
  // A character may not delete a folder that holds a protected document. Such a
  // folder is not empty, and is refused as any other that is not. A symbolic link
  // to one is deleted as any link is: what it leads to stays.
  if (await folderHoldsProtectedFile(resolved, context)) {
    await assertMissingNotUnreachable(resolved);
    logger.debug('doc_delete_folder: refused a folder that holds a protected document as not empty', { path: input.path, scope });
    return notEmpty();
  }

  // Database-backed mount: delete explicit folder rows
  if (resolved.mountType === 'database' && resolved.mountPointId) {
    try {
      await deleteDatabaseFolder(resolved.mountPointId, resolved.relativePath);
      logger.info('Deleted database folder', { path: input.path, scope });
      await postLibrarianFolderDeletedAnnouncement({
        chatId: context.chatId,
        folderPath: input.path,
        scope: scope as 'project' | 'document_store' | 'general',
        mountPoint: publishedMountPoint(resolved, input.mount_point),
        origin: await resolveActorOrigin(context),
        hiddenFromCharacters: leadsIntoDisguises(resolved),
      });
      return {
        success: true,
        result: { success: true, path: input.path, uri: await uriForResolvedPath(resolved) },
        formattedText: `Deleted folder: ${input.path}`,
      };
    } catch (error) {
      const errorMsg = toolFailureText(error, 'handleDeleteFolder');
      if (errorMsg.includes('not empty')) {
        return notEmpty();
      }
      if (errorMsg.toLowerCase().includes('not found')) {
        if (await databaseDocumentExists(resolved.mountPointId, resolved.relativePath)) {
          return { success: false, error: `Path is a file, not a folder: ${input.path}. doc_delete_folder deletes folders only; nothing was deleted.` };
        }
      }
      return { success: false, error: errorMsg };
    }
  }

  // The path must be a directory, when anything is there at all.
  const stat = await fs.stat(resolved.absolutePath).catch(() => null);
  if (stat && !stat.isDirectory()) {
    return { success: false, error: `Path is not a folder: ${input.path}` };
  }

  if (resolved.mountPointId) {
    // A folder-backed store: the store's folder delete removes the directory
    // and its folder row together (and a row whose directory has already
    // gone), so the listing does not keep the folder until the next scan.
    try {
      await deleteFolder({ mountPointId: resolved.mountPointId, relativePath: resolved.relativePath });
    } catch (error) {
      const errorMsg = toolErrorMessage(error);
      logger.debug('doc_delete_folder refused by the store', { path: input.path, scope, error: getErrorMessage(error) });
      if (error instanceof FileOpError && error.code === 'SOURCE_NOT_FOUND') {
        return { success: false, error: `Folder not found: ${input.path}` };
      }
      // The listing does not show an upload kept in the database, so the store's
      // own refusal, which names it, is passed on.
      const holdsUploads = errorMsg.includes('uploaded file(s)');
      if (error instanceof FileOpError && error.code === 'CONFLICT' && errorMsg.includes('not empty') && !holdsUploads) {
        return notEmpty();
      }
      return { success: false, error: errorMsg };
    }
  } else if (stat && resolved.entryPath !== undefined) {
    // In a project's legacy directory, a symbolic link to a folder: the link
    // goes, and the folder it leads to stays, as in a store. So do the
    // documents open through it, under their files' own paths.
    const openAt = { scope, mountPoint: publishedMountPoint(resolved, input.mount_point), mountPointId: resolved.mountPointId };
    const before = await openDocumentsBeforeMove({ ...openAt, folderPath: resolved.relativePath }, { chatId: context.chatId });
    await deleteResolvedFile(resolved);
    await sweepChatDocumentsAfterDelete({ ...openAt, deletedPath: resolved.relativePath, before }, { logFields: { chatId: context.chatId } });
  } else {
    // A project's legacy directory, in no store.
    if (!stat) {
      return { success: false, error: `Folder not found: ${input.path}` };
    }
    const entries = await fs.readdir(resolved.absolutePath);
    if (entries.length > 0) {
      return {
        success: false,
        error: `Folder is not empty: ${input.path} (contains ${entries.length} item${entries.length === 1 ? '' : 's'}). Only empty folders can be deleted.${seeContents()}`,
        formattedText: `Error: Folder "${input.path}" is not empty (${entries.length} item${entries.length === 1 ? '' : 's'}). Only empty folders can be deleted.`,
      };
    }
    assertDiskEntryInStore(resolved);
    await fs.rmdir(resolved.absolutePath);
  }

  logger.info('Deleted folder', {
    path: input.path,
    scope,
  });

  await postLibrarianFolderDeletedAnnouncement({
    chatId: context.chatId,
    folderPath: input.path,
    scope: scope as 'project' | 'document_store' | 'general',
    mountPoint: publishedMountPoint(resolved, input.mount_point),
    origin: await resolveActorOrigin(context),
    hiddenFromCharacters: leadsIntoDisguises(resolved),
  });

  const result: DocDeleteFolderOutput = {
    success: true,
    path: input.path,
    uri: await uriForResolvedPath(resolved),
  };

  return {
    success: true,
    result,
    formattedText: `Deleted folder: ${input.path}`,
  };
}

// --- doc_move_folder ---

export async function handleMoveFolder(
  rawInput: DocMoveFolderInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocMoveFolderOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` (or `uri`) for the source folder is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;

  // Resolve source path
  const writeContext = await buildWriteResolutionContext(input, context);
  const resolvedSource = await resolveFolderOrNothing(scope, input.path, writeContext);

  // Neither end of a folder move may lie in another character's core.
  if (resolvedSource) await assertPeerVaultCoreClosedToWrites(resolvedSource, context, 'folder');
  // As in doc_delete_folder: a closed file at the source is answered as nothing
  // there, and before anything is said of the destination, which is refused as
  // every write to such a file is.
  if (!resolvedSource || await isNothingToCaller(resolvedSource, context)) {
    return { success: false, error: `Source folder not found: ${input.path}` };
  }
  // Moving a folder relocates everything under it — a character may not move a
  // folder that holds a protected document. A symbolic link to one moves alone.
  await assertCharacterMayMoveFolder(resolvedSource, context);
  const resolvedDest = await resolvePathToCreate(scope, input.new_path, writeContext);
  await assertCharacterMayCreateAt(resolvedDest, context, 'folder');

  // Database-backed mount: route move through the database-store module
  if (resolvedSource.mountType === 'database' && resolvedSource.mountPointId) {
    try {
      await moveDatabaseFolder(
        resolvedSource.mountPointId,
        resolvedSource.relativePath,
        resolvedDest.relativePath
      );
      // By the canonical folder paths, as the file sweep above.
      await sweepChatDocumentsAfterFolderMove({
        scope,
        mountPoint: publishedMountPoint(resolvedSource, input.mount_point),
        mountPointId: resolvedSource.mountPointId,
        oldFolderPath: resolvedSource.relativePath,
        newFolderPath: resolvedDest.relativePath,
      }, { logFields: { chatId: context.chatId } });
      logger.info('Moved database folder', {
        from: input.path,
        to: input.new_path,
        scope,
      });
      const movedFolderUri = await uriForResolvedPath(resolvedDest);
      await postLibrarianMoveAnnouncement({
        chatId: context.chatId,
        oldDisplayTitle: path.basename(input.path),
        newDisplayTitle: path.basename(input.new_path),
        oldUri: await uriForResolvedPath(resolvedSource),
        newUri: movedFolderUri,
        scope: scope as 'project' | 'document_store' | 'general',
        mountPoint: publishedMountPoint(resolvedSource, input.mount_point),
        origin: await resolveActorOrigin(context),
        isFolder: true,
        hiddenFromCharacters: leadsIntoDisguises(resolvedSource) || leadsIntoDisguises(resolvedDest),
      });
      return {
        success: true,
        result: { success: true, old_path: input.path, new_path: input.new_path, uri: movedFolderUri },
        formattedText: `Moved folder: ${input.path} → ${input.new_path}`,
      };
    } catch (error) {
      const errorMsg = toolFailureText(error, 'handleMoveFolder');
      if (errorMsg.toLowerCase().includes('not found')) {
        if (await databaseDocumentExists(resolvedSource.mountPointId, resolvedSource.relativePath)) {
          return {
            success: false,
            error: `Source path is a file, not a folder: ${input.path}.` +
              toolHint(context.offer, 'doc_move_file', ' Use doc_move_file to rename or move files.'),
          };
        }
      }
      return { success: false, error: errorMsg };
    }
  }

  // The source must be a folder.
  try {
    const sourceStat = await fs.stat(resolvedSource.absolutePath);
    if (!sourceStat.isDirectory()) {
      return { success: false, error: `Source path is not a folder: ${input.path}` };
    }
  } catch {
    // In a store the folder move answers: one that holds only uploads kept in
    // the database has no directory.
    if (!resolvedSource.mountPointId) return { success: false, error: `Source folder not found: ${input.path}` };
  }

  try {
    if (resolvedSource.mountPointId) {
      // A folder-backed store: the store's folder move renames the directory
      // and carries its folder rows and file links along in place (ids,
      // captions, chunks and embeddings kept; each link's policy re-derived
      // from its new path), and sweeps the open documents under it.
      await moveFolder({
        mountPointId: resolvedSource.mountPointId,
        fromPath: resolvedSource.relativePath,
        destMountPointId: resolvedDest.mountPointId,
        toPath: resolvedDest.relativePath,
        chatId: context.chatId,
      });
    } else {
      // A project's legacy directory, in no store: nothing is indexed, so the
      // move on disk is all there is, and the open documents follow it here:
      // this project's, by whichever path they were open (#1151).
      const openAt = {
        scope,
        mountPoint: publishedMountPoint(resolvedSource, input.mount_point),
        mountPointId: resolvedSource.mountPointId,
      };
      const before = await openDocumentsBeforeMove({ ...openAt, folderPath: resolvedSource.relativePath }, { chatId: context.chatId });
      await moveResolvedFolder(resolvedSource, resolvedDest);
      await sweepChatDocumentsAfterFolderMove({
        ...openAt,
        oldFolderPath: resolvedSource.relativePath,
        newFolderPath: resolvedDest.relativePath,
        before,
      }, { logFields: { chatId: context.chatId } });
    }
  } catch (error) {
    const errorMsg = toolErrorMessage(error);
    logger.debug('doc_move_folder refused', { from: input.path, to: input.new_path, scope, error: getErrorMessage(error) });
    if ((error instanceof FileOpError && error.code === 'DEST_EXISTS')
      || (error instanceof PathResolutionError && error.code === 'PATH_TAKEN')) {
      return { success: false, error: `Destination already exists: ${input.new_path}. Move will not overwrite existing folders.` };
    }
    if (error instanceof FileOpError && error.code === 'SOURCE_NOT_FOUND') {
      return { success: false, error: `Source folder not found: ${input.path}` };
    }
    return { success: false, error: errorMsg };
  }

  logger.info('Moved folder', {
    from: input.path,
    to: input.new_path,
    scope,
  });

  const movedFolderUri = await uriForResolvedPath(resolvedDest);
  await postLibrarianMoveAnnouncement({
    chatId: context.chatId,
    oldDisplayTitle: path.basename(input.path),
    newDisplayTitle: path.basename(input.new_path),
    oldUri: await uriForResolvedPath(resolvedSource),
    newUri: movedFolderUri,
    scope: scope as 'project' | 'document_store' | 'general',
    mountPoint: publishedMountPoint(resolvedSource, input.mount_point),
    origin: await resolveActorOrigin(context),
    isFolder: true,
    hiddenFromCharacters: leadsIntoDisguises(resolvedSource) || leadsIntoDisguises(resolvedDest),
  });

  const result: DocMoveFolderOutput = {
    success: true,
    old_path: input.path,
    new_path: input.new_path,
    uri: movedFolderUri,
  };

  return {
    success: true,
    result,
    formattedText: `Moved folder: ${input.path} → ${input.new_path}`,
  };
}
