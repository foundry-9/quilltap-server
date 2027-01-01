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
import { findFileEntry, pathsThroughLinks } from '@/lib/mount-index/indexed-place';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import { possibleStoredBlobPaths } from '@/lib/mount-index/blob-transcode';
import { detectNativeText, mimeForExtension } from '@/lib/mount-index/path-utils';
import { writeDocToolBlob } from '@/lib/file-storage/doc-tool-blob-bridge';
import { FileOpError, storeShutForCharacter } from '@/lib/mount-index/file-op-error';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { noteFileText } from '@/lib/mount-index/closed-file-text';
import { ownVaultCoreRefusal } from '@/lib/characters/vault/core-guard';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { findStoreByRef } from '@/lib/mount-index/store-ref';
import { unreadStoresNote } from '@/lib/mount-index/unread-stores';
import {
  contentHiddenFromCharacters,
  documentHiddenFromCharacters,
  postLibrarianBlobWriteAnnouncement,
  postLibrarianDeleteAnnouncement,
} from '@/lib/services/librarian-notifications/writer';
import { beforeDocumentDelete } from '@/lib/services/librarian-notifications/deleted-open-documents';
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
  assertCharacterMayRead,
  assertCharacterMayWrite,
  assertCharacterMayCreateAt,
  PathNotWritableError,
  characterReadRuleFor,
  docStoreUriFor,
  buildDocStoreUriResolver,
  linkChangesPendingInTurn,
  noteTextShown,
  resolveActorOrigin,
} from './shared';
import { getErrorMessage } from '@/lib/error-utils';
import { toolErrorMessage, toolFailureText } from '@/lib/tool-failure';
import { toolHint } from '../../tool-hint';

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

/** What a blob tool says of a store it did not find: one that could not be read may be the one meant. */
const noSuchStore = (ref: string, unread: readonly string[]): string =>
  `Mount point not found or not linked to this project: ${ref}${unread.length > 0 ? ` ${unreadStoresNote(unread)}` : ''}`;

async function resolveBlobMountPointForRead(
  mountPointRef: string,
  context: DocEditToolContext,
  unread: string[]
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
  }, unread);
  const found = findStoreByRef(effectiveRef, mountPoints);
  return found ? { id: found.id, name: found.name, ownVaultGuarded: found.ownVaultGuarded } : null;
}

async function resolveBlobMountPointForWrite(
  mountPointRef: string,
  context: DocEditToolContext,
  unread: string[]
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
  }, unread);
  const found = findStoreByRef(effectiveRef, mountPoints);
  return found ? { id: found.id, name: found.name, ownVaultGuarded: found.ownVaultGuarded } : null;
}

/**
 * The own-vault core guard for a blob path: a refusal result when an opaque
 * character addresses a root-level file or a core folder of her own vault,
 * else null. A path under `Disguises/` is answered with `closed` to every
 * character (the portraits there are never a character's to see).
 */
function ownVaultBlobRefusal(
  mp: { id: string; ownVaultGuarded?: boolean },
  relativePath: string,
  context: DocEditToolContext,
  closed: string,
): { success: false; error: string } | null {
  if (isHiddenFromCharacterCaller(relativePath, context)) {
    logger.debug('Blob tools: Disguises/ is closed to characters', {
      mountPointId: mp.id,
      characterId: context.characterId,
    });
    return { success: false, error: closed };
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
 * {@link blobResolvedPath} for the gates, which ask about a file under the path
 * as the disk has it as well (`diskRelativePath`): in a folder-backed store the
 * file at the path may be named through a linked folder, and its entry is under
 * its own path (#1135), which is `entryRelativePath` where a link on disk has the
 * blob's name. It carries the store's own type: a folder-backed store has rules a
 * database-backed one has not.
 */
async function blobPathForGates(
  mp: { id: string; name: string; ownVaultGuarded?: boolean },
  relativePath: string,
  store: DocMountPoint | null
): Promise<ResolvedPath> {
  return {
    ...blobResolvedPath(mp, relativePath),
    ...(store ? { mountType: store.mountType } : {}),
    // A path that leaves the store on disk is still one: a blob is not on disk, so it may be there.
    ...(await pathsThroughLinks(store, relativePath)),
  };
}

/** Every path a blob may be filed at, from {@link blobPathForGates}. */
const placesOf = (gated: ResolvedPath): string[] =>
  [gated.relativePath, gated.diskRelativePath, gated.entryRelativePath].filter((p): p is string => p !== undefined);

/**
 * The gates for a blob path: the refusal, or every path the blob may be filed
 * at. An upload is filed where a linked folder really is (#1145), so the place
 * the path leads to on disk is one of them, and `Disguises/`, the core of a
 * guarded own vault and a file's own policy close it there too. A read asks the
 * shared read gate, a delete the shared write gate, and a write, which succeeds
 * where nothing is, the one for making something. `Disguises/` is answered as a
 * blob that is not there, or for a write as every path that cannot be written.
 * `asTyped` is the path a refused write names: a picture's `.webp` name is not one
 * the caller gave.
 */
async function blobGates(
  mp: { id: string; name: string; ownVaultGuarded?: boolean },
  relativePath: string,
  context: DocEditToolContext,
  action: 'read' | 'write' | 'delete',
  asTyped = relativePath,
): Promise<{ refusal: { success: false; error: string } } | { refusal: null; paths: string[] }> {
  const closed = action === 'write' ? new PathNotWritableError(asTyped).message : `Blob not found: ${relativePath}`;
  const refusal = ownVaultBlobRefusal(mp, relativePath, context, closed);
  if (refusal) return { refusal };
  // Nothing is closed to the operator, whose read needs no look at the disk.
  if (action === 'read' && context.operatorOverride === true) return { refusal: null, paths: [relativePath] };
  const facts = { action, mountPointId: mp.id, relativePath, characterId: context.characterId };
  const asClosed = { refusal: { success: false as const, error: closed } };
  try {
    const gated = await blobPathForGates(mp, relativePath, await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mp.id)));
    if (placesOf(gated).some((p) => isHiddenFromCharacterCaller(p, context))) {
      logger.debug('Blob tools: the path leads into Disguises/, which is closed to characters', facts);
      return asClosed;
    }
    if (action === 'read') await assertCharacterMayRead(gated, context);
    else if (action === 'delete') await assertCharacterMayWrite(gated, context);
    else await assertCharacterMayCreateAt(gated, context);
    return { refusal: null, paths: placesOf(gated) };
  } catch (err) {
    logger.debug('Blob tools: refused by the gates', { ...facts, error: getErrorMessage(err) });
    if (err instanceof PathNotWritableError) return asClosed;
    // A blob closed to characters, and one behind links that go round in a
    // circle, are both answered as one that is not there.
    const code = (err as { code?: unknown } | null)?.code;
    if (action !== 'write' && (code === 'NOT_FOUND' || code === 'ELOOP')) return asClosed;
    return { refusal: { success: false, error: toolFailureText(err, 'blobGates') } };
  }
}

/**
 * The blobs of a listing a caller may be shown. Each is asked about under the
 * path it is filed at and the one that leads to on disk: a blob filed under a
 * linked folder by an earlier version is hidden by the rules of its real place.
 * A closed file on disk at the blob's path hides it, as it does from a read.
 */
async function blobsOpenToCaller<T extends { relativePath: string }>(
  mp: { id: string; name: string; ownVaultGuarded?: boolean },
  metas: T[],
  context: DocEditToolContext
): Promise<T[]> {
  if (context.operatorOverride === true || metas.length === 0) return metas;
  const { isClosedOnDisk } = await characterReadRuleFor(mp.id, context);
  const isOwnVaultCore = ownVaultEntryFilter(mp);
  const store = await getRepositories().docMountPoints.findById(mp.id);
  const open: T[] = [];
  for (const meta of metas) {
    let gated: ResolvedPath;
    try {
      gated = await blobPathForGates(mp, meta.relativePath, store);
    } catch (err) {
      logger.warn('doc_list_blobs: left out a blob whose place on disk could not be followed', {
        mountPointId: mp.id, relativePath: meta.relativePath, error: getErrorMessage(err),
      });
      continue;
    }
    const places = placesOf(gated);
    let isClosed = places.some((p) => isHiddenFromCharacterCaller(p, context) || isOwnVaultCore(p, 'file'));
    for (const place of places) isClosed ||= await isClosedOnDisk(place);
    if (!isClosed) open.push(meta);
  }
  logger.debug('doc_list_blobs: found the blobs open to a character', {
    mountPointId: mp.id, characterId: context.characterId, held: metas.length, open: open.length,
  });
  return open;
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
  const store = blob ? null : await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId));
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
  const unread: string[] = [];
  const mp = await resolveBlobMountPointForWrite(target.mountPoint, context, unread);
  if (!mp) {
    return { success: false, error: noSuchStore(target.mountPoint, unread) };
  }
  // A store that is being converted (or is frozen) takes no blob. Asked
  // here, where the store row can be read in either process, so the refusal
  // is a plain tool error and nothing is sent to the parent to be refused
  // there. The byte pipeline asks again before it writes.
  try {
    await guardStoreWriteById(mp.id, 'write', { door: 'doc_write_blob', relativePath: target.path });
  } catch (err) {
    // Without the store's name, as every other doc tool answers it.
    const shut = storeShutForCharacter(err);
    if (shut !== null) return { success: false, error: shut };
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
  // The gates are the ones every other doc write passes: another character's
  // core, a project's or group's settings files, and the per-document policy of
  // whatever already holds the path.
  const gatedPaths: string[] = [];
  for (const candidatePath of candidatePaths) {
    const gates = await blobGates(mp, candidatePath, context, 'write', target.path);
    if (gates.refusal) return gates.refusal;
    gatedPaths.push(...gates.paths);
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
  // omitted: an overwrite then keeps the caption the file already has. The
  // parent refuses a path that a delete or a move of this turn has yet to settle.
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
      pendingInTurn: await linkChangesPendingInTurn(mp.id),
    });
  } catch (err) {
    logger.warn('doc_write_blob: the store refused the write', {
      mountPointId: mp.id,
      relativePath: target.path,
      error: getErrorMessage(err),
    });
    return { success: false, error: `Could not store the blob: ${toolErrorMessage(err)}` };
  }
  const sizeBytes = stored.sizeBytes;
  if (!gatedPaths.includes(stored.relativePath)) {
    // The gates ran on every path the pipeline's rename rule can produce, and
    // on where each leads on disk; a path outside them means the rules have
    // drifted apart.
    logger.warn('doc_write_blob: the blob was stored at a path the gates did not check', {
      mountPointId: mp.id,
      requestedPath: target.path,
      storedPath: stored.relativePath,
      gatedPaths,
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
    // The row has the policy of the bytes just stored. The bytes are asked too:
    // a row that cannot be read answers "not hidden".
    hiddenFromCharacters: await documentHiddenFromCharacters(mp.id, stored.relativePath)
      || (detectNativeText(stored.relativePath) === 'markdown'
        && contentHiddenFromCharacters(rawBytes.toString('utf-8'), stored.relativePath)),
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
  const unread: string[] = [];
  const mp = await resolveBlobMountPointForRead(target.mountPoint, context, unread);
  if (!mp) {
    return { success: false, error: noSuchStore(target.mountPoint, unread) };
  }
  const gates = await blobGates(mp, target.path, context, 'read');
  if (gates.refusal) return gates.refusal;
  const repos = getRepositories();
  const { blob: meta } = await blobPathOccupant(mp.id, target.path);
  if (!meta) {
    logger.debug('doc_read_blob: no blob to read at the path', { mountPointId: mp.id, relativePath: target.path });
    return { success: false, error: `Blob not found: ${target.path}` };
  }
  // Through a linked folder the blob has another path, which the gates have
  // asked about; one they have not is asked about now.
  if (!gates.paths.some((p) => sameStorePath(p, meta.relativePath))) {
    const own = await blobGates(mp, meta.relativePath, context, 'read');
    if (own.refusal) return { success: false, error: `Blob not found: ${target.path}` };
  }

  await noteTextShown({ mountPointId: mp.id, relativePath: meta.relativePath }, 'doc_read_blob');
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
  const unread: string[] = [];
  const mp = await resolveBlobMountPointForRead(mountPointRef, context, unread);
  if (!mp) {
    return { success: false, error: noSuchStore(mountPointRef, unread) };
  }
  // The core of an opaque character's own vault is left out of the listing,
  // and listing a core folder lists nothing.
  const isOwnVaultCore = ownVaultEntryFilter(mp);
  if (folder && isOwnVaultCore(folder, 'folder')) {
    return { success: false, error: ownVaultCoreRefusal(folder) };
  }
  const repos = getRepositories();
  // `Disguises/` is never listed to a character; listing it lists nothing.
  const metas = await blobsOpenToCaller(
    mp,
    await repos.docMountBlobs.listByMountPoint(mp.id, folder ? { folder } : {}),
    context
  );
  // A listing quotes a file by its description.
  await noteFileText(metas.filter((m) => m.description).map((m) => ({ mountPointId: mp.id, relativePath: m.relativePath })), 'doc_list_blobs');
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
  const unread: string[] = [];
  const mp = await resolveBlobMountPointForWrite(target.mountPoint, context, unread);
  if (!mp) {
    return { success: false, error: noSuchStore(target.mountPoint, unread) };
  }
  // The gates every other doc write passes, before anything is said about what
  // holds the path: a refusal that names the occupant ("is a document") would
  // otherwise tell a character about a file it is not allowed to see.
  const gates = await blobGates(mp, target.path, context, 'delete');
  if (gates.refusal) return gates.refusal;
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
    const useFileDelete = toolHint(context.offer, 'doc_delete_file', ' Use doc_delete_file to delete it.');
    let error = `Blob not found: ${target.path}`;
    if (isDocument) {
      error = `Not a blob: ${target.path} is a document; nothing was deleted.${useFileDelete}`;
    } else if (link) {
      error = `Not a blob: ${target.path} is a file kept outside the blob store; nothing was deleted.${useFileDelete}`;
    }
    return { success: false, error };
  }
  // As a read does: the blob found may be at a path the gates have not asked about.
  if (!gates.paths.some((p) => sameStorePath(p, blob.relativePath))) {
    const own = await blobGates(mp, blob.relativePath, context, 'delete');
    if (own.refusal) return { success: false, error: `Blob not found: ${target.path}` };
  }
  // Asked before the delete takes the row away.
  const { hiddenFromCharacters, closeDocuments } = await beforeDocumentDelete(
    { scope: 'document_store', mountPoint: mp.id, mountPointId: mp.id, relativePath: blob.relativePath },
    { actingChatId: context.chatId, origin: () => resolveActorOrigin(context) },
  );
  const resolved = blobResolvedPath(mp, blob.relativePath);
  // The document core's one delete: the link's chunks, a hard-link group of
  // one and the bytes once no other link holds them, plus the store event. In
  // the job child the link delete is buffered and committed by the parent.
  const outcome = await deleteDocument(resolved, { deletedBy: await resolveActorOrigin(context) });
  if (outcome !== 'deleted') {
    logger.debug('doc_delete_blob: nothing deleted', { mountPointId: mp.id, relativePath: blob.relativePath, outcome });
    return { success: false, error: `Blob not found: ${target.path}` };
  }
  logger.info('Deleted blob', { mountPointId: mp.id, relativePath: target.path });
  await closeDocuments();
  const deletedUri = await docStoreUriFor({ mountPointId: mp.id, mountPointName: mp.name, relativePath: target.path });
  await postLibrarianDeleteAnnouncement({
    chatId: context.chatId,
    displayTitle: path.basename(target.path),
    filePath: target.path,
    scope: 'document_store',
    mountPoint: mp.name,
    origin: await resolveActorOrigin(context),
    hiddenFromCharacters,
  });
  const result: DocDeleteBlobOutput = {
    success: true,
    mount_point: mp.name,
    relative_path: target.path,
    uri: deletedUri,
  };
  return { success: true, result, formattedText: `Deleted blob [${mp.name}] ${target.path}` };
}
