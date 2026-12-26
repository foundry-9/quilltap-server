/**
 * Blob tool handlers: doc_write_blob, doc_read_blob, doc_list_blobs,
 * doc_delete_blob.
 *
 * @module tools/handlers/doc-edit/blob-handlers
 */

import path from 'path';
import { getAccessibleMountPoints, resolveMountPointRef, parseQtapUri, type ResolvedPath } from '@/lib/doc-edit';
// Imported from the module, not the barrel: the canonical-path rule is the
// resolver's own, and the handler tests that mock the barrel must still get it.
import { canonicaliseDocEditPath, isHiddenFromCharacterCaller } from '@/lib/doc-edit/path-resolver';
import { deleteDocument } from '@/lib/documents/core';
import { diskPathOf, findFileEntry } from '@/lib/mount-index/indexed-place';
import { PathOutsideBaseError } from '@/lib/paths/resolve-inside';
import { possibleStoredBlobPaths } from '@/lib/mount-index/blob-transcode';
import { mimeForExtension } from '@/lib/mount-index/path-utils';
import { writeDocToolBlob } from '@/lib/file-storage/doc-tool-blob-bridge';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { ownVaultCoreRefusal } from '@/lib/characters/vault/core-guard';
import { getRepositories } from '@/lib/repositories/factory';
import { findStoreByRef } from '@/lib/mount-index/store-ref';
import {
  postLibrarianBlobWriteAnnouncement,
  postLibrarianDeleteAnnouncement,
} from '@/lib/services/librarian-notifications/writer';
import type { DocWriteBlobInput, DocWriteBlobOutput } from '../../doc-write-blob-tool';
import type { DocReadBlobInput, DocReadBlobOutput } from '../../doc-read-blob-tool';
import type { DocListBlobsInput, DocListBlobsOutput } from '../../doc-list-blobs-tool';
import type { DocDeleteBlobInput, DocDeleteBlobOutput } from '../../doc-delete-blob-tool';
import {
  logger,
  type DocEditToolContext,
  collectPeerCharacterIdsForReads,
  actingCharacterIsOpaqueToVaults,
  assertOwnVaultFileOpen,
  ownVaultEntryFilter,
  assertWriteDoesNotTargetPeerVault,
  assertCharacterMayWrite,
  docStoreUriFor,
  buildDocStoreUriResolver,
  resolveActorOrigin,
} from './shared';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { toolFailureText } from '@/lib/tool-failure';

/**
 * Project a blob tool's optional `uri` onto a `{ mountPoint, path }` pair.
 * Blobs live only in document stores, so a non-`document_store` scope is
 * rejected. When no `uri` is given, the explicit mount_point/path pass through.
 *
 * The path comes back canonical (`canonicaliseDocEditPath`), the form the
 * store's index holds: the blob tools address a store without
 * `resolveDocEditPath`, and every lookup and gate below must name a file by
 * the string the store reads. `allowRoot` is for a listing, whose path is a
 * folder and may be the store root (`''`).
 *
 * Throws a clear `Error` (surfaced as a tool error) on a project/general URI,
 * an absolute path, a `..` segment, or the root where a file is meant.
 */
function resolveBlobTarget(
  input: { uri?: string; mount_point?: string; path?: string },
  opts: { allowRoot?: boolean } = {}
): {
  mountPoint?: string;
  path?: string;
} {
  let mountPoint = input.mount_point;
  let typedPath = input.path;
  if (input.uri) {
    const parts = parseQtapUri(input.uri);
    if (parts.scope !== 'document_store') {
      throw new Error('Blobs live only in document stores; the qtap:// URI must name a store (or "self").');
    }
    mountPoint = parts.mountPoint;
    typedPath = parts.path;
  }
  if (typeof typedPath !== 'string') return { mountPoint, path: typedPath };
  const canonicalPath = canonicaliseDocEditPath(typedPath, {
    allowRoot: opts.allowRoot ?? false,
    scope: 'document_store',
  });
  if (canonicalPath !== typedPath) {
    logger.debug('Blob tool path canonicalised', { typed: typedPath, canonical: canonicalPath });
  }
  return { mountPoint, path: canonicalPath };
}

async function resolveBlobMountPointForRead(
  mountPointRef: string,
  context: DocEditToolContext
): Promise<{ id: string; name: string; ownVaultGuarded?: boolean } | null> {
  if (!context.projectId && !context.characterId && !context.mountPool && context.operatorOverride !== true) return null;
  // Translate the reserved self-token to the acting character's own vault ID so
  // `mount_point: "self"` resolves here too, mirroring the path resolver.
  const effectiveRef = await resolveMountPointRef(mountPointRef, context.characterId);
  const peerCharacterIds = await collectPeerCharacterIdsForReads(context);
  // The covenant applies to enumeration as well as resolution (bug 153): an
  // opaque character finds no peer vault here, and her own comes back
  // `ownVaultGuarded` so its core paths are refused by the callers.
  const guardOwnVault = await actingCharacterIsOpaqueToVaults(context);
  const mountPoints = await getAccessibleMountPoints({
    projectId: context.projectId,
    characterId: context.characterId,
    extraCharacterIds: guardOwnVault ? undefined : peerCharacterIds,
    guardOwnVault,
    mountPool: context.mountPool,
    operatorOverride: context.operatorOverride,
  });
  const found = findStoreByRef(effectiveRef, mountPoints);
  return found ? { id: found.id, name: found.name, ownVaultGuarded: found.ownVaultGuarded } : null;
}

async function resolveBlobMountPointForWrite(
  mountPointRef: string,
  context: DocEditToolContext
): Promise<{ id: string; name: string; ownVaultGuarded?: boolean } | null> {
  if (!context.projectId && !context.characterId && !context.mountPool && context.operatorOverride !== true) return null;
  // Translate the reserved self-token before matching. "self" is always the
  // acting character's own vault, never a peer's, so the peer-vault guard below
  // can run against the original reference unchanged.
  const effectiveRef = await resolveMountPointRef(mountPointRef, context.characterId);
  const peerCharacterIds = await collectPeerCharacterIdsForReads(context);
  // Writes must not land in a peer's vault — raise the dedicated read-only error
  // before we even enumerate accessible mounts.
  await assertWriteDoesNotTargetPeerVault(mountPointRef, peerCharacterIds);
  // See the read helper (bug 153).
  const guardOwnVault = await actingCharacterIsOpaqueToVaults(context);
  const mountPoints = await getAccessibleMountPoints({
    projectId: context.projectId,
    characterId: context.characterId,
    guardOwnVault,
    mountPool: context.mountPool,
    operatorOverride: context.operatorOverride,
  });
  const found = findStoreByRef(effectiveRef, mountPoints);
  return found ? { id: found.id, name: found.name, ownVaultGuarded: found.ownVaultGuarded } : null;
}

/**
 * The own-vault core guard for a blob path: a refusal result when an opaque
 * character addresses a root-level file or a core folder of her own vault,
 * else null. A path under `Disguises/` is answered as a missing blob to every
 * character (the portraits there are never a character's to see).
 */
function ownVaultBlobRefusal(
  mp: { id: string; ownVaultGuarded?: boolean },
  relativePath: string,
  context: DocEditToolContext
): { success: false; error: string } | null {
  if (isHiddenFromCharacterCaller(relativePath, context)) {
    logger.debug('Blob tools: Disguises/ is closed to characters; answered as not found', {
      mountPointId: mp.id,
      characterId: context.characterId,
    });
    return { success: false, error: `Blob not found: ${relativePath}` };
  }
  try {
    assertOwnVaultFileOpen({ ownVaultGuarded: mp.ownVaultGuarded, relativePath, mountPointId: mp.id }, context);
    return null;
  } catch (err) {
    return { success: false, error: toolFailureText(err, 'ownVaultBlobRefusal') };
  }
}

/**
 * A blob path as the per-document gates and the document core take it. A
 * blob's bytes live in the database (that is what a blob row is), so the path
 * resolves as a database-store path whatever the store's backend.
 */
function blobResolvedPath(
  mp: { id: string; name: string; ownVaultGuarded?: boolean },
  relativePath: string
): ResolvedPath {
  return {
    absolutePath: '',
    scope: 'document_store',
    mountPointId: mp.id,
    mountPointName: mp.name,
    mountType: 'database',
    relativePath,
    ownVaultGuarded: mp.ownVaultGuarded,
  };
}

/**
 * {@link blobResolvedPath} for the write gates, which ask for a file's policy
 * under the path as the disk has it as well (`diskRelativePath`): in a
 * folder-backed store the document at the path may be named through a linked
 * folder, and its entry is under its own path (#1135).
 */
async function blobPathForGates(
  mp: { id: string; name: string; ownVaultGuarded?: boolean },
  relativePath: string
): Promise<ResolvedPath> {
  const resolved = blobResolvedPath(mp, relativePath);
  const store = await getRepositories().docMountPoints.findById(mp.id);
  if (!store?.basePath || store.mountType === 'database') return resolved;
  try {
    const diskRelativePath = await diskPathOf(store, relativePath);
    return diskRelativePath === relativePath ? resolved : { ...resolved, diskRelativePath };
  } catch (err) {
    // The path leaves the store on disk. A blob is not on disk, so it may be there.
    if (err instanceof PathOutsideBaseError) return resolved;
    throw err;
  }
}

/**
 * What the store's index holds at a path, as the blob tools need to know it:
 * the blob there (if the file carries blob bytes), the link whatever it points
 * at, and whether the file is a document. A path is the blob tools' to write
 * or delete only when it is free or holds a blob and no document. A file named
 * through a linked folder has its link, or its blob, under its own path
 * (`relativePath`).
 */
async function blobPathOccupant(mountPointId: string, relativePath: string) {
  const repos = getRepositories();
  let blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, relativePath);
  const store = blob ? null : await repos.docMountPoints.findById(mountPointId);
  const entry = store ? await findFileEntry(store, relativePath, repos) : null;
  if (entry?.source === 'database' && store?.mountType !== 'database') {
    blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, entry.relativePath);
  }
  const link = blob ?? entry;
  const isDocument = link ? !!(await repos.docMountDocuments.findByFileId(link.fileId)) : false;
  return { blob, link, isDocument };
}

export async function handleWriteBlob(
  input: DocWriteBlobInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocWriteBlobOutput; error?: string; formattedText?: string }> {
  let target: { mountPoint?: string; path?: string };
  try {
    target = resolveBlobTarget(input);
  } catch (err) {
    return { success: false, error: toolFailureText(err, 'handleWriteBlob') };
  }
  if (!target.mountPoint || typeof target.path !== 'string') {
    return { success: false, error: 'A `mount_point` + `path` (or a `uri`) is required.' };
  }
  const mp = await resolveBlobMountPointForWrite(target.mountPoint, context);
  if (!mp) {
    return { success: false, error: `Mount point not found or not linked to this project: ${target.mountPoint}` };
  }
  // A store that is being converted (or is disabled) takes no blob. Asked
  // here, where the store row can be read in either process, so the refusal
  // is a plain tool error and nothing is sent to the parent to be refused
  // there. The byte pipeline asks again before it writes.
  try {
    await guardStoreWriteById(mp.id, 'write', { door: 'doc_write_blob', relativePath: target.path });
  } catch (err) {
    if (err instanceof FileOpError) {
      return { success: false, error: `${err.message} Nothing was written.` };
    }
    throw err;
  }
  let rawBytes: Buffer;
  try {
    rawBytes = Buffer.from(input.data_base64, 'base64');
  } catch (err) {
    return { success: false, error: `Invalid base64 payload: ${toolFailureText(err, 'handleWriteBlob')}` };
  }
  if (rawBytes.length === 0) {
    return { success: false, error: 'Empty blob payload' };
  }

  // The bytes are converted by the pipeline, not here, so the stored path is
  // not known yet: a bitmap takes a `.webp` name when its transcode succeeds
  // and keeps its own when it does not. Every path the write may land on
  // passes the gates before anything is stored. An empty type is read from
  // the path's extension, as the pipeline reads it.
  const contentType = input.mime_type || mimeForExtension(target.path);
  const candidatePaths = possibleStoredBlobPaths(target.path, contentType);
  for (const candidatePath of candidatePaths) {
    const refusal = ownVaultBlobRefusal(mp, candidatePath, context);
    if (refusal) return refusal;
  }
  // The gates every other doc write passes, on the paths the blob may be
  // stored at: another character's core, a project's or group's settings
  // files, and the per-document policy of whatever already holds the path.
  for (const candidatePath of candidatePaths) {
    try {
      await assertCharacterMayWrite(await blobPathForGates(mp, candidatePath), context);
    } catch (err) {
      logger.debug('doc_write_blob: refused by the write gates', {
        mountPointId: mp.id,
        relativePath: candidatePath,
        characterId: context.characterId,
      });
      return { success: false, error: toolFailureText(err, 'handleWriteBlob') };
    }
  }
  // A blob replaces a blob, never a document or a file kept outside the blob
  // store: a path holds one file, and a document is not the blob tools' to
  // replace. Checked after the gates, so a path the caller may not read is
  // reported by them and not described here.
  for (const candidatePath of candidatePaths) {
    const occupant = await blobPathOccupant(mp.id, candidatePath);
    if (occupant.link && (!occupant.blob || occupant.isDocument)) {
      logger.debug('doc_write_blob: refused a path held by a file that is not a blob', {
        mountPointId: mp.id,
        relativePath: candidatePath,
        isDocument: occupant.isDocument,
      });
      const held = occupant.isDocument ? 'a document' : 'a file kept outside the blob store';
      return {
        success: false,
        error:
          `${candidatePath} already holds ${held}, and doc_write_blob will not replace it with a blob; nothing was written. ` +
          `Choose another path for the blob.`,
      };
    }
  }

  // One write, through the byte pipeline (`writeDocToolBlob` → `writeStoreBlob`
  // → `storeMountFile`): images are stored as WebP, a PDF's or DOCX's text is
  // extracted and indexed, the store's event fires. In the job child the
  // bridge runs it in the parent over host-RPC, so what comes back is what
  // was stored in either process. An omitted description is passed as
  // omitted: an overwrite then keeps the caption the file already has.
  logger.debug('doc_write_blob: handing the bytes to the byte pipeline', {
    mountPointId: mp.id,
    relativePath: target.path,
    candidatePaths,
    mimeType: contentType,
    bytes: rawBytes.length,
    captionGiven: input.description !== undefined,
  });
  let stored: Awaited<ReturnType<typeof writeDocToolBlob>>;
  try {
    stored = await writeDocToolBlob({
      mountPointId: mp.id,
      relativePath: target.path,
      content: rawBytes,
      contentType,
      originalFileName: input.original_filename,
      description: input.description,
    });
  } catch (err) {
    logger.warn('doc_write_blob: the store refused the write', {
      mountPointId: mp.id,
      relativePath: target.path,
      error: getErrorMessage(err),
    });
    return { success: false, error: `Could not store the blob: ${publicErrorMessage(err)}` };
  }
  const sizeBytes = stored.sizeBytes;
  if (!candidatePaths.includes(stored.relativePath)) {
    // The gates ran on every path the pipeline's rename rule can produce; a
    // path outside them means the two rules have drifted apart.
    logger.warn('doc_write_blob: the blob was stored at a path the gates did not check', {
      mountPointId: mp.id,
      requestedPath: target.path,
      storedPath: stored.relativePath,
      candidatePaths,
    });
  }

  logger.info('Stored blob', {
    mountPointId: mp.id,
    relativePath: stored.relativePath,
    storedMimeType: stored.storedMimeType,
    sizeBytes,
  });

  const storedUri = await docStoreUriFor({ mountPointId: mp.id, mountPointName: mp.name, relativePath: stored.relativePath });

  await postLibrarianBlobWriteAnnouncement({
    chatId: context.chatId,
    displayTitle: path.basename(stored.relativePath),
    uri: storedUri,
    mountPoint: mp.name,
    mimeType: stored.storedMimeType,
    sizeBytes,
    description: input.description,
    origin: await resolveActorOrigin(context),
  });

  const result: DocWriteBlobOutput = {
    success: true,
    mount_point: mp.name,
    relative_path: stored.relativePath,
    uri: storedUri,
    size_bytes: sizeBytes,
    stored_mime_type: stored.storedMimeType,
    sha256: stored.sha256,
  };
  return {
    success: true,
    result,
    formattedText: `Uploaded blob to [${mp.name}] ${stored.relativePath} (${sizeBytes} bytes, ${stored.storedMimeType})`,
  };
}

export async function handleReadBlob(
  input: DocReadBlobInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocReadBlobOutput; error?: string; formattedText?: string }> {
  let target: { mountPoint?: string; path?: string };
  try {
    target = resolveBlobTarget(input);
  } catch (err) {
    return { success: false, error: toolFailureText(err, 'handleReadBlob') };
  }
  if (!target.mountPoint || typeof target.path !== 'string') {
    return { success: false, error: 'A `mount_point` + `path` (or a `uri`) is required.' };
  }
  const mp = await resolveBlobMountPointForRead(target.mountPoint, context);
  if (!mp) {
    return { success: false, error: `Mount point not found or not linked to this project: ${target.mountPoint}` };
  }
  const readRefusal = ownVaultBlobRefusal(mp, target.path, context);
  if (readRefusal) return readRefusal;
  const repos = getRepositories();
  const { blob: meta } = await blobPathOccupant(mp.id, target.path);
  // Through a linked folder the blob has another path, and that one may be
  // closed to characters where the path as typed is not.
  if (!meta || isHiddenFromCharacterCaller(meta.relativePath, context)) {
    logger.debug('doc_read_blob: no blob to read at the path', { mountPointId: mp.id, relativePath: target.path, hidden: !!meta });
    return { success: false, error: `Blob not found: ${target.path}` };
  }

  const result: DocReadBlobOutput = {
    mount_point: mp.name,
    relative_path: meta.relativePath,
    uri: await docStoreUriFor({ mountPointId: mp.id, mountPointName: mp.name, relativePath: meta.relativePath }),
    original_filename: meta.originalFileName,
    original_mime_type: meta.originalMimeType,
    stored_mime_type: meta.storedMimeType,
    size_bytes: meta.sizeBytes,
    sha256: meta.sha256,
    description: meta.description,
  };

  if (input.include_bytes) {
    const data = await repos.docMountBlobs.readData(meta.id);
    if (data) {
      result.data_base64 = data.toString('base64');
    }
  }

  return {
    success: true,
    result,
    formattedText: `Blob [${mp.name}] ${meta.relativePath} — ${meta.storedMimeType}, ${meta.sizeBytes} bytes${meta.description ? `\nDescription: ${meta.description}` : ''}`,
  };
}

export async function handleListBlobs(
  input: DocListBlobsInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocListBlobsOutput; error?: string; formattedText?: string }> {
  // A qtap:// URI may address a store root or a folder; its path becomes the
  // folder filter here. Either way the folder is canonical before it is
  // matched against the core guard or the index (the root, `''`, is no filter).
  let mountPointRef = input.mount_point;
  let folder = input.folder;
  try {
    if (input.uri) {
      const parts = resolveBlobTarget({ uri: input.uri }, { allowRoot: true });
      mountPointRef = parts.mountPoint;
      folder = parts.path ? parts.path : input.folder;
    }
    if (typeof folder === 'string') {
      folder = canonicaliseDocEditPath(folder, { allowRoot: true, scope: 'document_store' });
    }
  } catch (err) {
    return { success: false, error: toolFailureText(err, 'handleListBlobs') };
  }
  if (!mountPointRef) {
    return { success: false, error: 'A `mount_point` or a `uri` is required.' };
  }
  const mp = await resolveBlobMountPointForRead(mountPointRef, context);
  if (!mp) {
    return { success: false, error: `Mount point not found or not linked to this project: ${mountPointRef}` };
  }
  // The core of an opaque character's own vault is left out of the listing,
  // and listing a core folder lists nothing.
  const isOwnVaultCore = ownVaultEntryFilter(mp);
  if (folder && isOwnVaultCore(folder, 'folder')) {
    return { success: false, error: ownVaultCoreRefusal(folder) };
  }
  const repos = getRepositories();
  // `Disguises/` is never listed to a character; listing it lists nothing.
  const metas = (await repos.docMountBlobs.listByMountPoint(
    mp.id,
    folder ? { folder } : {}
  )).filter(m => !isOwnVaultCore(m.relativePath, 'file') && !isHiddenFromCharacterCaller(m.relativePath, context));
  const uriResolver = await buildDocStoreUriResolver();
  const result: DocListBlobsOutput = {
    mount_point: mp.name,
    blobs: metas.map(m => ({
      relative_path: m.relativePath,
      uri: uriResolver.uriForMount(mp.name, mp.id, m.relativePath),
      original_filename: m.originalFileName,
      original_mime_type: m.originalMimeType,
      stored_mime_type: m.storedMimeType,
      size_bytes: m.sizeBytes,
      description: m.description,
    })),
    total: metas.length,
  };
  const formatted = metas.length === 0
    ? `No blobs in [${mp.name}]${folder ? ` under ${folder}` : ''}.`
    : `${metas.length} blobs in [${mp.name}]:\n` +
      metas.map(m => `  ${m.relativePath}  (${m.storedMimeType}, ${m.sizeBytes} bytes)${m.description ? `  — ${m.description}` : ''}`).join('\n');
  return { success: true, result, formattedText: formatted };
}

export async function handleDeleteBlob(
  input: DocDeleteBlobInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocDeleteBlobOutput; error?: string; formattedText?: string }> {
  let target: { mountPoint?: string; path?: string };
  try {
    target = resolveBlobTarget(input);
  } catch (err) {
    return { success: false, error: toolFailureText(err, 'handleDeleteBlob') };
  }
  if (!target.mountPoint || typeof target.path !== 'string') {
    return { success: false, error: 'A `mount_point` + `path` (or a `uri`) is required.' };
  }
  const mp = await resolveBlobMountPointForWrite(target.mountPoint, context);
  if (!mp) {
    return { success: false, error: `Mount point not found or not linked to this project: ${target.mountPoint}` };
  }
  const deleteRefusal = ownVaultBlobRefusal(mp, target.path, context);
  if (deleteRefusal) return deleteRefusal;
  // The gates every other doc write passes, before anything is said about what
  // holds the path: a refusal that names the occupant ("is a document") would
  // otherwise tell a character about a file it is not allowed to see.
  try {
    await assertCharacterMayWrite(await blobPathForGates(mp, target.path), context);
  } catch (err) {
    logger.debug('doc_delete_blob: refused by the write gates', {
      mountPointId: mp.id,
      relativePath: target.path,
      characterId: context.characterId,
    });
    return { success: false, error: toolFailureText(err, 'handleDeleteBlob') };
  }
  // Only a blob is deleted here: a path whose file carries no blob bytes, or
  // whose file is a document, is refused — documents are deleted through
  // `doc_delete_file` (the document core).
  const { blob, link, isDocument } = await blobPathOccupant(mp.id, target.path);
  if (!blob || isDocument) {
    logger.debug('doc_delete_blob: refused a path that is not a blob', {
      mountPointId: mp.id,
      relativePath: target.path,
      exists: !!link,
      isDocument,
    });
    let error = `Blob not found: ${target.path}`;
    if (isDocument) {
      error = `Not a blob: ${target.path} is a document; use the document tools (doc_delete_file) to delete it.`;
    } else if (link) {
      error = `Not a blob: ${target.path} is a file kept outside the blob store; use doc_delete_file to delete it.`;
    }
    return { success: false, error };
  }
  const resolved = blobResolvedPath(mp, blob.relativePath);
  // The document core's one delete: the link's chunks, a hard-link group of
  // one and the bytes once no other link holds them, plus the store event. In
  // the job child the link delete is buffered and committed by the parent.
  const outcome = await deleteDocument(resolved);
  if (outcome !== 'deleted') {
    logger.debug('doc_delete_blob: nothing deleted', { mountPointId: mp.id, relativePath: blob.relativePath, outcome });
    return { success: false, error: `Blob not found: ${target.path}` };
  }
  logger.info('Deleted blob', { mountPointId: mp.id, relativePath: target.path });
  const deletedUri = await docStoreUriFor({ mountPointId: mp.id, mountPointName: mp.name, relativePath: target.path });
  await postLibrarianDeleteAnnouncement({
    chatId: context.chatId,
    displayTitle: path.basename(target.path),
    filePath: target.path,
    scope: 'document_store',
    mountPoint: mp.name,
    origin: await resolveActorOrigin(context),
  });
  const result: DocDeleteBlobOutput = {
    success: true,
    mount_point: mp.name,
    relative_path: target.path,
    uri: deletedUri,
  };
  return { success: true, result, formattedText: `Deleted blob [${mp.name}] ${target.path}` };
}
