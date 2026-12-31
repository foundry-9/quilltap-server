/**
 * Import document stores (Scriptorium): mount-point configs plus, for
 * database-backed mounts, folder structures, document bodies, blobs, the
 * links' meta and subjects (4.18 bundles), and project↔store links. Source mount-point ids are mapped onto the created/
 * reused targets and promoted onto idMaps.mountPoints for later reconciliation
 * (e.g. characterDocumentMountPointId).
 *
 * @module import/quilltap-import/import-document-stores
 */

import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import type {
  ExportedDocumentStore,
  ExportedDocumentStoreDocument,
  ExportedDocumentStoreBlob,
  ExportedProjectDocMountLink,
  ExportedDocumentStoreLinkMeta,
} from '@/lib/export/types';
import {
  DocMountLinkMetaSchema,
  DocMountLinkSubjectSchema,
  type DocMountLinkMeta,
  type DocMountLinkSubject,
} from '@/lib/schemas/mount-index.types';
import { type ImportOptions, type IdMappingState, type DocumentStoreImportCounts, getPreserveIdsCreateOptions } from './types';
import { nextUniqueMountPointName } from '@/lib/mount-index/unique-mount-point-name';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { emptyStore } from '@/lib/mount-index/delete-store-cascade';
import { refreshMountPoint } from '@/lib/mount-index/watcher';
import { withRepositoryFallbacks, withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';
import { convertWrittenSvgBlobs, svgConversionWarning } from '@/lib/mount-index/svg-blob-conversion';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { sha256OfString } from '@/lib/utils/sha256';
import { bundledClosedAs } from '@/lib/export/closed-flags';
import { flagsToClose } from '@/lib/mount-index/hard-link-names';
import { withImportedItemFileGlyph } from './import-glyphs';
import { keptContentsWarning, keptUploadsWarning, mayWriteKeptStoreUpload } from './kept-store-contents';
import { BundledPathRoom } from './bundled-path-room';
import { readdressCommonplaceFile } from '@/lib/memory/commonplace-file';

/**
 * A path a bundle supplies, in the store's own form. A bundle is a file from
 * outside: its paths go into the index as given unless they are checked here,
 * and an index row is trusted by everything that later reads it. Throws on a
 * path that climbs out of its store; the caller skips that entry and says so.
 */
function bundledStorePath(relativePath: unknown): string {
  if (typeof relativePath !== 'string') {
    throw new Error('the bundle gives it no path');
  }
  return normaliseRelativePath(relativePath);
}

/** A file name a bundle supplies: a name, never a path. */
function bundledFileName(fileName: unknown, relativePath: string): string {
  const leaf = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  if (typeof fileName !== 'string' || fileName === '' || /[\\/]/.test(fileName)) return leaf;
  return fileName;
}

/** {@link bundledFileName}, or the name in the path when the file was given another one here. */
function bundledNameAt(fileName: unknown, bundledPath: string, relativePath: string): string {
  const leaf = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  return leaf === bundledPath.slice(bundledPath.lastIndexOf('/') + 1) ? bundledFileName(fileName, relativePath) : leaf;
}

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

/** The caption and origin a bundle carries for an SVG document (5.0 bundles), each when it is there. */
function bundledSvgFacts(
  doc: ExportedDocumentStoreDocument,
  relativePath: string,
): Pick<ExportedDocumentStoreDocument, 'description' | 'originalFileName' | 'originalMimeType'> {
  if (!isSvgFilePath(relativePath)) return {};
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
  const facts = {
    description: text(doc.description),
    originalFileName: text(doc.originalFileName),
    originalMimeType: text(doc.originalMimeType),
  };
  moduleLogger.debug('Importing an SVG document with its caption and origin', { hasCaption: !!facts.description });
  return facts;
}

/**
 * A store that reads a directory on this machine (filesystem or Obsidian)
 * rather than living in the database. An archive may describe such a store,
 * but it may not choose where it points or switch it on: the operator does.
 */
export function isHostPathStore(mp: { mountType?: string | null }): boolean {
  return mp.mountType !== 'database';
}

export async function importDocumentStores(
  mountPoints: ExportedDocumentStore[],
  folders: any[],
  documents: ExportedDocumentStoreDocument[],
  blobs: ExportedDocumentStoreBlob[],
  projectLinks: ExportedProjectDocMountLink[],
  options: ImportOptions,
  _userRepos: RepositoryContainer,
  idMaps: IdMappingState,
  warnings: string[],
  linkMeta: ExportedDocumentStoreLinkMeta[] = []
): Promise<DocumentStoreImportCounts> {
  const counts: DocumentStoreImportCounts = { mountPoints: 0, folders: 0, documents: 0, blobs: 0, projectLinks: 0, linkMeta: 0 };

  // Document stores are instance-scoped, not user-scoped — use the global
  // repository container.
  const globalRepos = getRepositories();

  // Map source mountPointId → target mountPointId so we can rewrite
  // documents/blobs to the mount points we end up creating or reusing.
  // Also promoted onto idMaps.mountPoints for cross-entity reconciliation
  // (e.g. characterDocumentMountPointId).
  const idMap = idMaps.mountPoints;

  const existingStores = await globalRepos.docMountPoints.findAll();
  // Identity is the store id, not its name (Bug 11 fix 2). Matching by name
  // silently redirected an overwrite onto an unrelated store that happened to
  // inherit the old name after a rename; matching by id targets the store the
  // archive actually came from.
  const byId = new Map(existingStores.map(s => [s.id, s]));
  // Store names are one case-insensitive namespace; track every name we see
  // (pre-existing + created this run) so neither a clash with an existing
  // store nor a duplicate inside the import payload mints a colliding name.
  const takenNames = new Set(existingStores.map(s => s.name));
  // Overwritten stores whose contents this import does not replace (their
  // settings are written), and ones it leaves alone altogether.
  const keepsContents = new Map<string, { name: string; uploadsLeft: string[] }>();
  const leftAlone = new Set<string>();
  const takesDocuments = (mountPointId: string) => !keepsContents.has(mountPointId) && !leftAlone.has(mountPointId);

  for (const mp of mountPoints) {
    try {
      // Skip-if-present rehydrate (spec §6/F4): the mount survived the prune.
      // Resolve source → target as identity and leave its settings untouched.
      if (options.preserveIds && idMaps.preserveIdsSkips.has(mp.id)) {
        idMap.set(mp.id, mp.id);
        continue;
      }

      const existing = byId.get(mp.id);
      if (existing) {
        if (options.conflictStrategy === 'skip') {
          idMap.set(mp.id, existing.id);
          continue;
        }
        if (options.conflictStrategy === 'overwrite') {
          // The store as it is now: the list was read before the stores ahead
          // of this one were written, and what may be replaced goes by the kind.
          const here = await withStrictRepositoryFailures(() => globalRepos.docMountPoints.findById(existing.id));
          if (!here) throw new Error('it was deleted while the import ran');
          // The archive's name, unless another store now holds it (the
          // namespace is shared; this store's own current name never counts
          // against it).
          const overwriteName =
            here.name.trim().toLowerCase() === mp.name.trim().toLowerCase()
              ? mp.name
              : nextUniqueMountPointName(
                  new Set([...takenNames].filter((n) => n.trim().toLowerCase() !== here.name.trim().toLowerCase())),
                  mp.name
                );
          // An archive never re-points an existing store: its basePath and
          // mountType stay as the operator set them. A host-path store also
          // keeps its own enabled flag.
          if (here.basePath !== (mp.basePath ?? '') || here.mountType !== mp.mountType) {
            moduleLogger.debug('Overwrite keeps the existing store location', {
              mountPointId: here.id,
              existingMountType: here.mountType,
              archiveMountType: mp.mountType,
            });
          }
          // The settings go first, in one step: a name that is taken, or a
          // conversion that holds the store, leaves it whole.
          const written = await globalRepos.docMountPoints.updateSettingsUnlessConverting(here.id, {
            name: overwriteName,
            storeType: mp.storeType ?? 'documents',
            includePatterns: mp.includePatterns,
            excludePatterns: mp.excludePatterns,
            ...(isHostPathStore(here) ? {} : { enabled: mp.enabled }),
          });
          if (!written) {
            // References to the store still name it.
            idMap.set(mp.id, here.id);
            leftAlone.add(here.id);
            moduleLogger.warn('Overwrite left a store alone: a conversion holds it', { mountPointId: here.id });
            warnings.push(`Document store "${here.name}" is being converted, so it was left as it is. Import the file again when the conversion has finished.`);
            continue;
          }
          takenNames.add(overwriteName);

          if (isHostPathStore(mp) || isHostPathStore(here)) {
            // Nothing in the file could take the place of what is here.
            idMap.set(mp.id, here.id);
            counts.mountPoints++;
            keepsContents.set(here.id, { name: overwriteName, uploadsLeft: [] });
            moduleLogger.debug('Overwrite keeps the contents of a store', {
              mountPointId: here.id, existingMountType: here.mountType, archiveMountType: mp.mountType,
            });
            warnings.push(keptContentsWarning(overwriteName, !isHostPathStore(mp)));
            const patternsChanged =
              JSON.stringify([here.includePatterns, here.excludePatterns]) !== JSON.stringify([mp.includePatterns, mp.excludePatterns]);
            if (isHostPathStore(here) && patternsChanged) {
              // Its watcher goes by the patterns it was started with. Not
              // waited for: it lets a file that is being indexed finish.
              withRepositoryFallbacks(() => refreshMountPoint(here.id)).catch((error) => {
                moduleLogger.warn('Failed to refresh the watcher of an overwritten store', { mountPointId: here.id, error: getErrorMessage(error) });
              });
            }
            continue;
          }

          // Drop the store's links, chunks and folders before replacing, and
          // the content rows only this store linked — content another store
          // still links is shared and must survive (#191). Folders were left
          // standing pre-fix, so an identical re-import kept stale husks and
          // logged UNIQUE warnings (Bug 11 fix 1).
          const emptied = emptyStore(here.id);
          await globalRepos.docMountFolders.deleteByMountPointId(here.id);
          moduleLogger.debug('Emptied store before overwrite import', { mountPointId: here.id, ...emptied });
          idMap.set(mp.id, here.id);
          counts.mountPoints++;
          // A store this import wrote: its items' pictures follow the bundle's ids.
          idMaps.writtenRows.add(here.id);
          continue;
        }
        // 'duplicate' — fall through to create a freshly-named, freshly-id'd
        // mount point (the archive id is already taken, so it can't be reused).
      }

      const name = nextUniqueMountPointName(
        takenNames,
        existing && options.conflictStrategy === 'duplicate' ? `${mp.name} (imported)` : mp.name
      );
      takenNames.add(name);
      // Preserve the archive's store id on create (Bug 11 fix 3) so a later
      // re-import is recognised as an overwrite of this store rather than
      // stranger-cloned every time. Only when the id is free — a 'duplicate'
      // import onto an id clash must mint a fresh id instead.
      const createOptions = options.preserveIds
        ? getPreserveIdsCreateOptions(mp.id, options)
        : !existing
          ? { id: mp.id }
          : undefined;
      // A host-path store arrives switched off: it is not scanned until the
      // operator has seen where it points and enabled it.
      const hostPath = isHostPathStore(mp);
      if (hostPath) {
        moduleLogger.debug('Importing host-path store disabled', {
          sourceMountPointId: mp.id,
          mountType: mp.mountType,
          basePath: mp.basePath,
        });
        warnings.push(
          `Document store "${name}" points at a folder on this machine (${mp.basePath || 'no path'}) and was imported disabled; check its path and enable it in the Scriptorium.`
        );
      }
      const created = await globalRepos.docMountPoints.create(
        {
          name,
          basePath: hostPath ? mp.basePath : '',
          mountType: mp.mountType,
          storeType: mp.storeType ?? 'documents',
          includePatterns: mp.includePatterns,
          excludePatterns: mp.excludePatterns,
          enabled: hostPath ? false : mp.enabled,
          lastScannedAt: null,
          scanStatus: 'idle',
          lastScanError: null,
          conversionStatus: 'idle',
          conversionError: null,
          fileCount: 0,
          chunkCount: 0,
          totalSizeBytes: 0,
          // The repository keeps only the former names no store here holds or
          // used to hold; this instance's own history wins.
          formerNames: mp.formerNames,
        },
        createOptions
      );
      idMap.set(mp.id, created.id);
      idMaps.writtenRows.add(created.id);
      counts.mountPoints++;
    } catch (error) {
      const msg = getErrorMessage(error);
      warnings.push(`Failed to import mount point "${mp.name}": ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to import mount point', { name: mp.name, error: msg });
    }
  }

  // One path of a database store is a file or a folder, and not both: the
  // second to arrive takes another name.
  const rooms = new Map<string, BundledPathRoom | null>();
  const roomIn = async (sourceMountId: string, targetMountId: string): Promise<BundledPathRoom | null> => {
    let room = rooms.get(sourceMountId);
    if (room === undefined) {
      const isHere = (record: { mountPointId: string }) => record.mountPointId === sourceMountId;
      room = await BundledPathRoom.of(targetMountId, [
        ...folders.filter(isHere).map((folder) => folder.path),
        ...documents.filter(isHere).map((doc) => doc.relativePath),
        ...blobs.filter(isHere).map((blob) => blob.relativePath),
      ], warnings);
      rooms.set(sourceMountId, room);
    }
    return room;
  };

  // Folders — database-backed only; filesystem/obsidian sources don't export folders.
  // Import folders before documents so document folderId FKs resolve correctly.
  //
  // Two lookup maps let later records resolve their folder in the target store:
  //  - folderIdBySourceId: source folder id → created folder id (exports carry
  //    `id` on folder records since F4; older bundles omit it);
  //  - folderIdByPath: (target mount, path) → created folder id, used to
  //    resolve parentId (folders arrive parent-first, shortest path first) and
  //    as the fallback for bundles that predate carried folder ids.
  // The folder namespace is case-insensitive, so path keys are lowercased.
  const folderIdBySourceId = new Map<string, string>();
  const folderIdByPath = new Map<string, string>();
  const folderPathKey = (mountId: string, path: string) => `${mountId}::${path.toLowerCase()}`;

  for (const folder of folders) {
    const targetMountId = idMap.get(folder.mountPointId);
    if (!targetMountId || !takesDocuments(targetMountId)) continue;

    let folderPath: string;
    try {
      folderPath = bundledStorePath(folder.path);
    } catch (error) {
      const msg = getErrorMessage(error);
      logger.warn('Skipped a bundled folder with a path that cannot be stored', {
        context: 'import-document-stores',
        mountPointId: targetMountId,
        error: msg,
      });
      warnings.push(`Skipped folder "${String(folder.path)}": ${publicErrorMessage(error)}`);
      continue;
    }

    const rememberFolder = (createdId: string) => {
      if (folder.id) folderIdBySourceId.set(folder.id, createdId);
      folderIdByPath.set(folderPathKey(targetMountId, folderPath), createdId);
    };

    // Skip-if-present rehydrate (spec §6/F4): the folder survived the prune
    // at exactly this id — record it for path/parent resolution and move on.
    if (options.preserveIds && folder.id && idMaps.preserveIdsSkips.has(folder.id)) {
      rememberFolder(folder.id);
      continue;
    }

    try {
      // Under preserveIds the bundle's folder ids ARE the created ids, so the
      // carried parentId is right when that folder is here: imported one
      // iteration earlier, or already in this store. A bundle can also carry a
      // parentId whose folder row was gone when it was made (#1118). Then, and
      // always without preserveIds, where a source id means nothing, the parent
      // is the folder at the parent path, made when the store has none.
      const room = await roomIn(folder.mountPointId, targetMountId);
      const bundledPath = folderPath;
      folderPath = (await room?.settle(bundledPath, 'folder')) ?? bundledPath;
      const preserveFolderId =
        options.preserveIds && folder.id ? { id: folder.id as string } : undefined;
      const parentPath = folderPath.includes('/')
        ? folderPath.slice(0, folderPath.lastIndexOf('/'))
        : '';
      let parentId: string | null = null;
      if (preserveFolderId && folder.parentId) {
        parentId = folderIdBySourceId.get(folder.parentId)
          ?? ((await globalRepos.docMountFolders.findById(folder.parentId))?.mountPointId === targetMountId ? folder.parentId : null);
      }
      if (!parentId && parentPath) {
        parentId = folderIdByPath.get(folderPathKey(targetMountId, parentPath))
          ?? await ensureFolderPath(targetMountId, parentPath);
        moduleLogger.debug('Imported folder filed under its parent by path', { mountPointId: targetMountId, folderPath, parentId });
      }

      const created = await globalRepos.docMountFolders.create(
        {
          mountPointId: targetMountId,
          parentId,
          name: folderPath === bundledPath ? bundledFileName(folder.name, folderPath) : folderPath.slice(folderPath.lastIndexOf('/') + 1),
          path: folderPath,
        },
        preserveFolderId
      );
      rememberFolder(created.id);
      room?.took(folderPath, 'folder');
      counts.folders++;
    } catch (error) {
      moduleLogger.warn('Part of an imported document store was left out', { error: getErrorMessage(error) });
      warnings.push(`Failed to import folder "${folderPath}": ${publicErrorMessage(error)}`);
    }
  }

  /**
   * Resolve a record's folder in the *target* store. The bundle's folderId is
   * a source-instance row id: it maps through folderIdBySourceId when the
   * bundle carried folder ids, and falls back to the containing directory of
   * the record's relativePath for older bundles. linkDocumentContent /
   * linkBlobContent derive folderId from relativePath as the single source of
   * truth regardless — this keeps the caller's value honest so the "caller
   * folderId disagrees" warning stays meaningful.
   */
  const resolveTargetFolderId = (
    sourceFolderId: string | null | undefined,
    relativePath: string,
    targetMountId: string
  ): string | null => {
    if (sourceFolderId) {
      const mapped = folderIdBySourceId.get(sourceFolderId);
      if (mapped) return mapped;
    }
    const dir = relativePath.includes('/')
      ? relativePath.slice(0, relativePath.lastIndexOf('/'))
      : '';
    return dir ? folderIdByPath.get(folderPathKey(targetMountId, dir)) ?? null : null;
  };

  // Documents — database-backed only; filesystem/obsidian sources keep their
  // documents on disk.
  //
  // Hard-link groups are re-established in a second pass, keyed by the group id
  // the export carried. The imported ids are never reused directly: they are
  // only a grouping token here, and re-binding through bindLinkGroup mints a
  // fresh id, so importing the same archive twice can't fuse the two copies
  // into one group.
  const membersByExportedGroup = new Map<string, Array<{ linkId: string; relativePath: string }>>();

  for (const doc of documents) {
    const targetMountId = idMap.get(doc.mountPointId);
    if (!targetMountId || !takesDocuments(targetMountId)) continue;

    // Skip-if-present rehydrate (spec §6/F4): this link survived the prune —
    // the live row wins over the bundle's copy.
    if (options.preserveIds && doc.linkId && idMaps.preserveIdsSkips.has(doc.linkId)) {
      idMaps.storedFiles.set(doc.linkId, doc.linkId);
      continue;
    }

    try {
      // linkDocumentContent handles file + document + link in one shot. Under
      // preserveIds the bundle's carried row ids are claimed (they are only
      // honored for rows actually created — content-addressed dedup wins).
      const bundledPath = bundledStorePath(doc.relativePath);
      const room = await roomIn(doc.mountPointId, targetMountId);
      const relativePath = (await room?.settle(bundledPath, 'file')) ?? bundledPath;
      // An Atlas or Inventory file's glyph SVG is cleaned on the way in; a
      // changed file is hashed and measured afresh.
      // A vault's memory digest names its subject by id, which may be new here.
      const content = readdressCommonplaceFile(
        bundledPath,
        withImportedItemFileGlyph(bundledPath, doc.content, warnings),
        (id) => idMaps.characters.get(id),
      );
      const changed = content !== doc.content;
      const { link } = await globalRepos.docMountFileLinks.linkDocumentContent({
        mountPointId: targetMountId,
        relativePath,
        fileName: bundledNameAt(doc.fileName, bundledPath, relativePath),
        folderId: resolveTargetFolderId(doc.folderId, relativePath, targetMountId),
        fileType: doc.fileType,
        content,
        contentSha256: changed ? sha256OfString(content) : doc.contentSha256,
        plainTextLength: changed ? content.length : doc.plainTextLength,
        fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
        ...bundledSvgFacts(doc, relativePath),
        ...flagsToClose(relativePath, bundledClosedAs(doc)),
        ...(options.preserveIds
          ? { fileId: doc.fileId ?? undefined, linkId: doc.linkId ?? undefined }
          : {}),
      });
      room?.took(relativePath, 'file');
      if (doc.linkId) {
        idMaps.storedFiles.set(doc.linkId, link.id);
      }
      if (doc.linkGroupId) {
        const existing = membersByExportedGroup.get(doc.linkGroupId);
        const member = { linkId: link.id, relativePath };
        if (existing) existing.push(member);
        else membersByExportedGroup.set(doc.linkGroupId, [member]);
      }
      counts.documents++;
    } catch (error) {
      moduleLogger.warn('Part of an imported document store was left out', { error: getErrorMessage(error) });
      warnings.push(`Failed to import document "${doc.relativePath}": ${publicErrorMessage(error)}`);
    }
  }

  // A group whose other members fell outside the export's scope arrives with a
  // single member and is simply left un-linked — a group of one is not a link.
  for (const [exportedGroupId, members] of membersByExportedGroup) {
    const [anchor, ...rest] = members;
    for (const member of rest) {
      const warnSeparate = (reason: string) => warnings.push(
        `"${member.relativePath}" was a hard link of "${anchor.relativePath}" and could not be linked again, so they are now separate files: ${reason}`);
      const where = { exportedGroupId, anchorLinkId: anchor.linkId, linkId: member.linkId };
      try {
        if (await globalRepos.docMountFileLinks.bindLinkGroup(anchor.linkId, member.linkId) === null) {
          moduleLogger.warn('A hard link of an imported document store could not be made again: a link has gone', where);
          warnSeparate('one of them is no longer in its store');
        }
      } catch (error) {
        moduleLogger.warn('A hard link of an imported document store could not be made again', { ...where, error: getErrorMessage(error) });
        warnSeparate(publicErrorMessage(error));
      }
    }
  }

  // Blobs — universal across mount types. The `.svg` ones written here are
  // looked at again below, once everything known of them is in place.
  const writtenSvgLinkIds: string[] = [];
  const keptStoreUploads = new Set<string>();
  for (const blob of blobs) {
    const targetMountId = idMap.get(blob.mountPointId);
    if (!targetMountId || leftAlone.has(targetMountId)) continue;

    // Skip-if-present rehydrate (spec §6/F4): the avatar blob and its link
    // survived the prune — the live rows win over the bundle's copy.
    if (options.preserveIds && blob.linkId && idMaps.preserveIdsSkips.has(blob.linkId)) {
      idMaps.storedFiles.set(blob.linkId, blob.linkId);
      continue;
    }

    try {
      const data = Buffer.from(blob.dataBase64, 'base64');
      const bundledPath = bundledStorePath(blob.relativePath);
      const room = await roomIn(blob.mountPointId, targetMountId);
      const relativePath = (await room?.settle(bundledPath, 'file')) ?? bundledPath;
      const kept = keepsContents.get(targetMountId);
      if (kept && !(await mayWriteKeptStoreUpload(targetMountId, relativePath))) {
        kept.uploadsLeft.push(relativePath);
        continue;
      }
      const created = await globalRepos.docMountBlobs.create({
        mountPointId: targetMountId,
        relativePath,
        originalFileName: blob.originalFileName,
        originalMimeType: blob.originalMimeType,
        storedMimeType: blob.storedMimeType,
        sha256: blob.sha256,
        description: blob.description,
        data,
        // Byte fidelity: an imported bundle must come back exactly as it was
        // archived, so the write-side image normalization is skipped here.
        // A character archived and rehydrated has to round-trip identically,
        // and the bundle's recorded sha256 has to keep matching the bytes.
        normalizeImages: false,
        // A hard link of the upload may be in a store the file says nothing of.
        thisLinkOnly: true,
        ...flagsToClose(blob.relativePath, bundledClosedAs(blob)),
        ...(options.preserveIds
          ? {
              fileId: blob.fileId ?? undefined,
              linkId: blob.linkId ?? undefined,
              blobId: blob.blobId ?? undefined,
            }
          : {}),
      });
      room?.took(relativePath, 'file');
      if (blob.linkId) {
        idMaps.storedFiles.set(blob.linkId, created.linkId);
      }
      if (kept) keptStoreUploads.add(created.linkId);
      if (isSvgFilePath(blob.relativePath)) writtenSvgLinkIds.push(created.linkId);
      // Restore the extractedText sidecar on imports from 4.3-dev+ exports.
      // Older exports omit these fields; keep the blob in the default 'none'
      // state so on-upload extraction has nothing to re-run.
      const hasExtractionMetadata =
        blob.extractedText !== undefined ||
        blob.extractionStatus !== undefined ||
        blob.extractionError !== undefined;
      if (hasExtractionMetadata) {
        try {
          await globalRepos.docMountBlobs.updateExtractedText(created.id, {
            extractedText: blob.extractedText ?? null,
            extractedTextSha256: blob.extractedTextSha256 ?? null,
            extractionStatus: blob.extractionStatus ?? 'none',
            extractionError: blob.extractionError ?? null,
          }, created.linkId);
        } catch (error) {
          // The file itself is in.
          moduleLogger.warn('The extracted text of an imported file was left out', { linkId: created.linkId, error: getErrorMessage(error) });
          warnings.push(`Imported "${blob.relativePath}" without the text that was read from it: ${publicErrorMessage(error)}`);
        }
      }
      counts.blobs++;
    } catch (error) {
      moduleLogger.warn('Part of an imported document store was left out', { error: getErrorMessage(error) });
      warnings.push(`Failed to import blob "${blob.relativePath}": ${publicErrorMessage(error)}`);
    }
  }

  for (const { name, uploadsLeft } of keepsContents.values()) {
    if (uploadsLeft.length > 0) warnings.push(keptUploadsWarning(name, uploadsLeft));
  }

  // Link meta and subjects (4.18 bundles): what each document or blob is,
  // beside the link this import wrote for it. Only a link this import wrote
  // (or a rehydrate kept) takes meta; one whose store was skipped is left as
  // it is here.
  counts.linkMeta = await importStoreLinkMeta(linkMeta, idMaps, warnings, keptStoreUploads);

  // A bundle made before 5.0 carries every `.svg` as a blob. The ones that are
  // plain text become documents here, as the upgrade makes them: its migration
  // will not run again for these (#1002). The bytes, the link's id and its
  // dates stay as the bundle has them. `counts.blobs` counts what the bundle
  // carried, however it is kept.
  const svgs = await convertWrittenSvgBlobs(writtenSvgLinkIds);
  const svgWarning = svgConversionWarning(svgs.failed);
  if (svgWarning) warnings.push(`${svgWarning}.`);

  // Project ↔ mount-point links — remap both IDs through the respective
  // maps. Projects are imported earlier in the pipeline so idMaps.projects
  // is already populated by the time we get here. Skip any link whose
  // project or mount point didn't survive the import.
  const existingLinks = projectLinks.length > 0
    ? await globalRepos.projectDocMountLinks.findAll()
    : [];
  const existingLinkKeys = new Set(
    existingLinks.map(l => `${l.projectId}::${l.mountPointId}`)
  );
  for (const link of projectLinks) {
    const targetMountId = idMap.get(link.mountPointId);
    const targetProjectId = idMaps.projects.get(link.projectId);
    if (!targetMountId || !targetProjectId) {
      continue;
    }
    const key = `${targetProjectId}::${targetMountId}`;
    if (existingLinkKeys.has(key)) {
      // Already linked after an overwrite/skip on an existing mount point.
      continue;
    }
    try {
      await globalRepos.projectDocMountLinks.create({
        projectId: targetProjectId,
        mountPointId: targetMountId,
      });
      existingLinkKeys.add(key);
      counts.projectLinks++;
    } catch (error) {
      moduleLogger.warn('Part of an imported document store was left out', { error: getErrorMessage(error) });
      warnings.push(
        `Failed to link project ${targetProjectId} to mount point ${targetMountId}: ${publicErrorMessage(error)}`
      );
    }
  }

  return counts;
}

/**
 * A subject id of a store link's meta, as it lands: the id this import gave
 * the chat, character, project, group or message it names, else the id as it
 * is. A subject is polymorphic (`files.linkedTo` was, and the id-field table
 * keeps an unresolved one): a wardrobe, Inventory, Atlas or disguise item
 * keeps its id across an import, since its file carries it, so an id no map
 * knows is kept rather than dropped.
 */
function storeSubjectId(id: string, idMaps: IdMappingState): string {
  const mapped =
    idMaps.characters.get(id) ??
    idMaps.chats.get(id) ??
    idMaps.projects.get(id) ??
    idMaps.groups.get(id);
  if (mapped) return mapped;
  for (const messages of idMaps.messages.values()) {
    const message = messages.get(id);
    if (message) return message;
  }
  return id;
}

/**
 * Write the meta and subjects a bundle carried for its store links
 * (`doc_mount_link_meta` records), on the links this import wrote for them
 * (`idMaps.storedFiles`). `INSERT OR IGNORE`: meta already on a link (a
 * rehydrate's live link) is kept, except on `writtenOver`, uploads whose link
 * was here and has the bundle's bytes now. Tags follow the tag map; subjects follow
 * {@link storeSubjectId}. Returns how many links took meta; a record that
 * does not fit the schema is skipped with a warning.
 */
async function importStoreLinkMeta(
  records: readonly ExportedDocumentStoreLinkMeta[],
  idMaps: IdMappingState,
  warnings: string[],
  writtenOver: ReadonlySet<string>,
): Promise<number> {
  if (records.length === 0) return 0;
  const meta: DocMountLinkMeta[] = [];
  const subjects: DocMountLinkSubject[] = [];
  let unmapped = 0;
  let malformed = 0;
  for (const record of records) {
    const linkId = record.linkId ? idMaps.storedFiles.get(record.linkId) : undefined;
    if (!linkId) {
      unmapped++;
      continue;
    }
    const parsed = DocMountLinkMetaSchema.safeParse({
      ...record.meta,
      linkId,
      tags: (record.meta?.tags ?? []).map((tagId) => idMaps.tags.get(tagId) ?? tagId),
    });
    if (!parsed.success) {
      malformed++;
      continue;
    }
    meta.push(parsed.data);
    for (const subjectId of record.subjects ?? []) {
      const subject = DocMountLinkSubjectSchema.safeParse({
        linkId,
        subjectId: storeSubjectId(subjectId, idMaps),
        createdAt: parsed.data.createdAt,
      });
      if (subject.success) subjects.push(subject.data);
    }
  }
  if (malformed > 0) {
    warnings.push(`${malformed} document-store file detail record(s) in the bundle were malformed and were skipped.`);
  }
  let written = 0;
  if (meta.length > 0 || subjects.length > 0) {
    try {
      const { docMountLinkMeta } = getRepositories();
      const replacing = meta.filter((row) => writtenOver.has(row.linkId));
      for (const row of replacing) await docMountLinkMeta.upsertLinkMeta(row.linkId, { meta: row });
      const adding = meta.filter((row) => !writtenOver.has(row.linkId));
      written = replacing.length + (await docMountLinkMeta.addRows(adding, subjects)).meta;
    } catch (error) {
      const msg = getErrorMessage(error);
      warnings.push(`Failed to import the details of document-store files: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to import store link meta', { records: records.length, error: msg });
    }
  }
  moduleLogger.debug('Imported store link meta', {
    records: records.length,
    planned: meta.length,
    subjects: subjects.length,
    written,
    unmapped,
    malformed,
  });
  return written;
}
