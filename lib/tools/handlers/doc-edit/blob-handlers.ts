/**
 * Blob tool handlers: doc_write_blob, doc_read_blob, doc_list_blobs,
 * doc_delete_blob.
 *
 * @module tools/handlers/doc-edit/blob-handlers
 */

import path from 'path';
import { getAccessibleMountPoints, resolveMountPointRef, parseQtapUri, type ResolvedPath } from '@/lib/doc-edit';
import { deleteDocument } from '@/lib/documents/core';
import { normaliseBlobRelativePath } from '@/lib/mount-index/blob-transcode';
import { transcodeBlobForStore } from '@/lib/mount-index/normalize-blob-image';
import { ownVaultCoreRefusal } from '@/lib/characters/vault/core-guard';
import { getRepositories } from '@/lib/repositories/factory';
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
  assertPeerVaultCoreClosedToWrites,
  assertNotOwnerOverlayFile,
  ownVaultEntryFilter,
  assertWriteDoesNotTargetPeerVault,
  assertCharacterMayWrite,
  docStoreUriFor,
  buildDocStoreUriResolver,
  resolveActorOrigin,
} from './shared';

/**
 * Project a blob tool's optional `uri` onto a `{ mountPoint, path }` pair.
 * Blobs live only in document stores, so a non-`document_store` scope is
 * rejected. When no `uri` is given, the explicit mount_point/path pass through.
 * Throws a clear `Error` (surfaced as a tool error) on a project/general URI.
 */
function resolveBlobTarget(input: { uri?: string; mount_point?: string; path?: string }): {
  mountPoint?: string;
  path?: string;
} {
  if (input.uri) {
    const parts = parseQtapUri(input.uri);
    if (parts.scope !== 'document_store') {
      throw new Error('Blobs live only in document stores; the qtap:// URI must name a store (or "self").');
    }
    return { mountPoint: parts.mountPoint, path: parts.path };
  }
  return { mountPoint: input.mount_point, path: input.path };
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
  const needle = effectiveRef.toLowerCase();
  const found = mountPoints.find(
    mp => mp.name.toLowerCase() === needle || mp.id === effectiveRef
  );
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
  const needle = effectiveRef.toLowerCase();
  const found = mountPoints.find(
    mp => mp.name.toLowerCase() === needle || mp.id === effectiveRef
  );
  return found ? { id: found.id, name: found.name, ownVaultGuarded: found.ownVaultGuarded } : null;
}

/**
 * The own-vault core guard for a blob path: a refusal result when an opaque
 * character addresses a root-level file or a core folder of her own vault,
 * else null.
 */
function ownVaultBlobRefusal(
  mp: { id: string; ownVaultGuarded?: boolean },
  relativePath: string,
  context: DocEditToolContext
): { success: false; error: string } | null {
  try {
    assertOwnVaultFileOpen({ ownVaultGuarded: mp.ownVaultGuarded, relativePath, mountPointId: mp.id }, context);
    return null;
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function handleWriteBlob(
  input: DocWriteBlobInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocWriteBlobOutput; error?: string; formattedText?: string }> {
  let target: { mountPoint?: string; path?: string };
  try {
    target = resolveBlobTarget(input);
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!target.mountPoint || typeof target.path !== 'string') {
    return { success: false, error: 'A `mount_point` + `path` (or a `uri`) is required.' };
  }
  const mp = await resolveBlobMountPointForWrite(target.mountPoint, context);
  if (!mp) {
    return { success: false, error: `Mount point not found or not linked to this project: ${target.mountPoint}` };
  }
  let rawBytes: Buffer;
  try {
    rawBytes = Buffer.from(input.data_base64, 'base64');
  } catch (err) {
    return { success: false, error: `Invalid base64 payload: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (rawBytes.length === 0) {
    return { success: false, error: 'Empty blob payload' };
  }

  const transcoded = await transcodeBlobForStore({ mountPointId: mp.id, relativePath: target.path, data: rawBytes, mimeType: input.mime_type });
  const finalPath = normaliseBlobRelativePath(target.path, transcoded.storedMimeType);
  const refusal = ownVaultBlobRefusal(mp, finalPath, context);
  if (refusal) return refusal;
  // Another character's core, and a project's or group's settings files, take
  // no blob either (the same gates a document write passes).
  try {
    const writeTarget = { mountPointId: mp.id, relativePath: finalPath };
    await assertPeerVaultCoreClosedToWrites(writeTarget, context);
    await assertNotOwnerOverlayFile(writeTarget, context);
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }

  const repos = getRepositories();
  const stored = await repos.docMountBlobs.create({
    mountPointId: mp.id,
    relativePath: finalPath,
    originalFileName: input.original_filename,
    originalMimeType: input.mime_type,
    storedMimeType: transcoded.storedMimeType,
    sha256: transcoded.sha256,
    description: input.description ?? '',
    data: transcoded.data,
  });

  logger.info('Stored blob', {
    mountPointId: mp.id,
    relativePath: stored.relativePath,
    storedMimeType: stored.storedMimeType,
    sizeBytes: stored.sizeBytes,
  });

  const storedUri = await docStoreUriFor({ mountPointId: mp.id, mountPointName: mp.name, relativePath: stored.relativePath });

  await postLibrarianBlobWriteAnnouncement({
    chatId: context.chatId,
    displayTitle: path.basename(stored.relativePath),
    uri: storedUri,
    mountPoint: mp.name,
    mimeType: stored.storedMimeType,
    sizeBytes: stored.sizeBytes,
    description: input.description,
    origin: await resolveActorOrigin(context),
  });

  const result: DocWriteBlobOutput = {
    success: true,
    mount_point: mp.name,
    relative_path: stored.relativePath,
    uri: storedUri,
    size_bytes: stored.sizeBytes,
    stored_mime_type: stored.storedMimeType,
    sha256: stored.sha256,
  };
  return {
    success: true,
    result,
    formattedText: `Uploaded blob to [${mp.name}] ${stored.relativePath} (${stored.sizeBytes} bytes, ${stored.storedMimeType})`,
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
    return { success: false, error: err instanceof Error ? err.message : String(err) };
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
  const meta = await repos.docMountBlobs.findByMountPointAndPath(mp.id, target.path);
  if (!meta) {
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
  // folder filter here.
  let mountPointRef = input.mount_point;
  let folder = input.folder;
  if (input.uri) {
    let parts;
    try {
      parts = resolveBlobTarget({ uri: input.uri });
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
    mountPointRef = parts.mountPoint;
    folder = parts.path ? parts.path : input.folder;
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
  const metas = (await repos.docMountBlobs.listByMountPoint(
    mp.id,
    folder ? { folder } : {}
  )).filter(m => !isOwnVaultCore(m.relativePath, 'file'));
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
    return { success: false, error: err instanceof Error ? err.message : String(err) };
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
  const repos = getRepositories();
  // Only a blob is deleted here: a path whose file carries no blob bytes, or
  // whose file is a document, is refused — documents are deleted through
  // `doc_delete_file` (the document core).
  const blob = await repos.docMountBlobs.findByMountPointAndPath(mp.id, target.path);
  const link = blob ?? (await repos.docMountFileLinks.findByMountPointAndPath(mp.id, target.path));
  const isDocument = link ? !!(await repos.docMountDocuments.findByFileId(link.fileId)) : false;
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
  // The blob's bytes live in the database (that is what a blob row is), so the
  // path resolves as a database-store path whatever the store's backend.
  const resolved: ResolvedPath = {
    absolutePath: '',
    scope: 'document_store',
    mountPointId: mp.id,
    mountPointName: mp.name,
    mountType: 'database',
    basePath: '',
    relativePath: blob.relativePath,
    ownVaultGuarded: mp.ownVaultGuarded,
  };
  // The same per-document write policy every other doc write honours.
  try {
    await assertCharacterMayWrite(resolved, context);
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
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
