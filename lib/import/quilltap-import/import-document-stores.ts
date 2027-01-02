/**
 * Import document stores (Scriptorium): mount-point configs plus, for
 * database-backed mounts, folder structures, document bodies, blobs, the
 * links' meta and subjects (4.18 bundles), and project↔store links. Source mount-point ids are mapped onto the created/
 * reused targets and promoted onto idMaps.mountPoints for later reconciliation
 * (e.g. characterDocumentMountPointId). A database-backed store that is
 * overwritten is built beside the old one and swapped in at the end
 * (`store-overwrites.ts`). A store that Skip passes over keeps what it has and
 * gets only what it lacks.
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
import { ensureFolderRows } from '@/lib/mount-index/folder-paths';
import { refreshMountPoint } from '@/lib/mount-index/watcher';
import { withRepositoryFallbacks, withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';
import { convertWrittenSvgBlobs, svgConversionWarning } from '@/lib/mount-index/svg-blob-conversion';
import { builtInOpenedWarning, builtInStoreName } from '@/lib/mount-index/built-in-stores';
import { archivedOwnerOf } from '@/lib/mount-index/archived-owner';
import { storeIsFrozen } from '@/lib/mount-index/capabilities';
import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { StoreSwapRefusedError } from '@/lib/mount-index/swap-store';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
import { mapTagIds } from '@/lib/tags/ids';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { sha256OfString } from '@/lib/utils/sha256';
import { bundledClosedAs } from '@/lib/export/closed-flags';
import { flagsToClose } from '@/lib/mount-index/hard-link-names';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { withImportedItemFileGlyph } from './import-glyphs';
import { keptContentsWarning, keptUploadsWarning, mayWriteKeptStoreUpload, skippedFolderDocumentsWarning } from './kept-store-contents';
import { BundledPathRoom, readHeldContents, type HeldContents } from './bundled-path-room';
import { keptOpenWarning, recordFailureText, StoreOverwrites } from './store-overwrites';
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

/** A record of the bundle that is left out because of its path. Every other failure is a failed write. */
class UnstorablePathError extends Error {
  constructor(cause: unknown) {
    super(publicErrorMessage(cause), { cause });
    this.name = 'UnstorablePathError';
  }
}

async function asPath(work: () => string | Promise<string>): Promise<string> {
  try {
    return await work();
  } catch (error) {
    throw new UnstorablePathError(error);
  }
}

/** The caption a bundle carries for a document, and the origin of an SVG (5.0 bundles), each when it is there. */
function bundledFacts(
  doc: ExportedDocumentStoreDocument,
  relativePath: string,
): Pick<ExportedDocumentStoreDocument, 'description' | 'originalFileName' | 'originalMimeType'> {
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
  if (!isSvgFilePath(relativePath)) return doc.description ? { description: text(doc.description) } : {};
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
  const counts: DocumentStoreImportCounts = {
    mountPoints: 0, folders: 0, documents: 0, blobs: 0, projectLinks: 0, linkMeta: 0,
    skippedStores: 0, skippedFolders: 0, skippedDocuments: 0, skippedBlobs: 0,
  };
  // A store that is overwritten is built beside the old one, and swapped in at
  // the end. Whatever ends the import before that takes what was built out.
  const overwrites = new StoreOverwrites(idMaps, counts, warnings);
  try {
    await importStoresAndContents(
      { mountPoints, folders, documents, blobs, projectLinks, linkMeta }, options, idMaps, warnings, counts, overwrites,
    );
  } finally {
    overwrites.close();
  }
  return counts;
}

interface BundledStores {
  mountPoints: ExportedDocumentStore[];
  folders: any[];
  documents: ExportedDocumentStoreDocument[];
  blobs: ExportedDocumentStoreBlob[];
  projectLinks: ExportedProjectDocMountLink[];
  linkMeta: ExportedDocumentStoreLinkMeta[];
}

async function importStoresAndContents(
  { mountPoints, folders, documents, blobs, projectLinks, linkMeta }: BundledStores,
  options: ImportOptions,
  idMaps: IdMappingState,
  warnings: string[],
  counts: DocumentStoreImportCounts,
  overwrites: StoreOverwrites,
): Promise<void> {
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
  // settings are written), stores that Skip passed over (and what each holds),
  // and ones this import leaves alone altogether.
  const keepsContents = new Map<string, { name: string; bundledInDatabase: boolean; uploadsLeft: string[] }>();
  const skippedStores = new Map<string, string>();
  const heldByStore = new Map<string, HeldContents>();
  const skippedHostLeftOut = new Map<string, { documents: number; uploads: string[] }>();
  const skippedHostLeftOutOf = (mountPointId: string) => {
    let entry = skippedHostLeftOut.get(mountPointId);
    if (!entry) {
      entry = { documents: 0, uploads: [] };
      skippedHostLeftOut.set(mountPointId, entry);
    }
    return entry;
  };
  const skippedRecords = {
    folders: new Set<string>(),
    documents: new Set<string>(),
    blobs: new Set<string>(),
  };
  const skipKey = (mountPointId: string, relativePath: string) => `${mountPointId}\0${foldStorePath(relativePath)}`;
  const skipRecord = (
    kind: 'documents' | 'blobs',
    mountPointId: string,
    relativePath: string,
    sourceLinkId: string | null | undefined,
    hereLinkId?: string,
  ): void => {
    skippedRecords[kind].add(skipKey(mountPointId, relativePath));
    if (sourceLinkId && hereLinkId) {
      idMaps.storedFiles.set(sourceLinkId, hereLinkId);
      (idMaps.linksLeftAlone ??= new Set()).add(sourceLinkId);
    }
    moduleLogger.debug('Skipped a record already in the document store', { mountPointId, kind });
  };
  const leftAlone = (idMaps.storesLeftAlone ??= new Set<string>());
  // Source vault id → id of the character this import created for it. Under
  // Skip, a leftover store with that id is not reused or touched; the newly
  // created character gets its vault from the file under a fresh id instead.
  const createdCharacterByVault = new Map<string, string>();
  for (const [characterId, sourceVaultId] of idMaps.characterVaultMounts) {
    if (!idMaps.skippedCharacterVaults.has(sourceVaultId) && !createdCharacterByVault.has(sourceVaultId)) {
      createdCharacterByVault.set(sourceVaultId, characterId);
    }
  }
  const takesNothing = (mountPointId: string) => leftAlone.has(mountPointId) || overwrites.isStopped(mountPointId);
  const takesDocuments = (mountPointId: string) => !keepsContents.has(mountPointId) && !takesNothing(mountPointId);

  for (const mp of mountPoints) {
    try {
      // Skip-if-present rehydrate (spec §6/F4): the mount survived the prune.
      // Resolve source → target as identity and leave its settings untouched.
      if (options.preserveIds && idMaps.preserveIdsSkips.has(mp.id)) {
        idMap.set(mp.id, mp.id);
        continue;
      }

      const existing = byId.get(mp.id);
      let createdVaultForCharacter: string | undefined;
      if (existing) {
        if (options.conflictStrategy === 'skip') {
          createdVaultForCharacter = createdCharacterByVault.get(mp.id);
          if (!createdVaultForCharacter) {
            idMap.set(mp.id, existing.id);
            skippedStores.set(existing.id, existing.name);
            continue;
          }
          // Listed before in this file: the new store has been made, and a
          // second listing makes no second one.
          if (idMap.has(mp.id)) continue;
          // Fall through to the create path shared with Duplicate: this store
          // is the file's vault of a character this import created, so it gets
          // a fresh store of its own and the leftover store here stays as it is.
        } else if (options.conflictStrategy === 'overwrite') {
          // Listed before, and left alone then: neither its settings nor its
          // contents are written, whatever this list says of it.
          if (leftAlone.has(existing.id)) continue;
          // The store as it is now: the list was read before the stores ahead
          // of this one were written, and what may be replaced goes by the kind.
          let here: Awaited<ReturnType<typeof globalRepos.docMountPoints.findById>>;
          let ownerArchived = false;
          try {
            here = await withStrictRepositoryFailures(() => globalRepos.docMountPoints.findById(existing.id));
            ownerArchived = here !== null && (await archivedOwnerOf(here)) !== null;
          } catch (error) {
            overwrites.leaveAlone(mp, existing, error);
            continue;
          }
          if (!here) throw new Error('it was deleted while the import ran');
          // Frozen, it keeps its settings and its contents (#1512). The swap asks
          // again (`swap-store.ts`); this is for what is not swapped as well.
          if (storeIsFrozen(here)) {
            moduleLogger.debug('An overwrite of a frozen store is refused', { mountPointId: here.id });
            overwrites.leaveAlone(mp, here, new StoreSwapRefusedError(here.id, 'frozen'));
            continue;
          }
          // Nor does the vault of an archived character take new contents or settings.
          if (ownerArchived) {
            moduleLogger.debug('An overwrite of an archived character\'s vault is refused', { mountPointId: here.id });
            overwrites.leaveAlone(mp, here, new StoreSwapRefusedError(here.id, 'archived'));
            continue;
          }
          // The archive's name, unless another store now holds it (the
          // namespace is shared; this store's own current name never counts
          // against it).
          const nameHere = overwrites.nameToCome(here.id) ?? here.name;
          const overwriteName =
            nameHere.trim().toLowerCase() === mp.name.trim().toLowerCase()
              ? mp.name
              : nextUniqueMountPointName(
                  new Set([...takenNames].filter((n) => n.trim().toLowerCase() !== nameHere.trim().toLowerCase())),
                  mp.name
                );
          // An archive never re-points an existing store: its basePath and
          // mountType stay as the operator set them. Nor does one
          // freeze a store: it is not frozen here, and stays so.
          if (here.basePath !== (mp.basePath ?? '') || here.mountType !== mp.mountType) {
            moduleLogger.debug('Overwrite keeps the existing store location', {
              mountPointId: here.id,
              existingMountType: here.mountType,
              archiveMountType: mp.mountType,
            });
          }
          const settings = {
            name: overwriteName,
            storeType: mp.storeType ?? 'documents',
            includePatterns: mp.includePatterns,
            excludePatterns: mp.excludePatterns,
          };

          if (!isHostPathStore(here) && (!isHostPathStore(mp) || overwrites.nameToCome(here.id) !== undefined)) {
            // Its contents are replaced, with its settings, once the new ones
            // have all been written. A store the file lists again stays with
            // the build that has begun, whatever kind the second list gives it.
            await overwrites.begin(mp, here, settings);
            if (overwrites.nameToCome(here.id) !== undefined) takenNames.add(overwriteName);
            continue;
          }

          // Nothing in the file could take the place of what is here. The
          // settings go in one step: a name that is taken, or a conversion that
          // holds the store, leaves it whole.
          const written = await globalRepos.docMountPoints.updateSettingsUnlessConverting(here.id, settings);
          if (!written) {
            // References to the store still name it.
            idMap.set(mp.id, here.id);
            leftAlone.add(here.id);
            moduleLogger.warn('Overwrite left a store alone: a conversion holds it', { mountPointId: here.id });
            warnings.push(`Document store "${here.name}" is being converted, so it was left as it is. Import the file again when the conversion has finished.`);
            continue;
          }
          takenNames.add(overwriteName);
          if (mp.enabled === false && !isHostPathStore(mp)) warnings.push(keptOpenWarning(`Document store "${overwriteName}"`));

          idMap.set(mp.id, here.id);
          overwrites.count(here.id, 'mountPoints', here.id);
          keepsContents.set(here.id, { name: overwriteName, bundledInDatabase: !isHostPathStore(mp), uploadsLeft: [] });
          moduleLogger.debug('Overwrite keeps the contents of a store', {
            mountPointId: here.id, existingMountType: here.mountType, archiveMountType: mp.mountType,
          });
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
        // 'duplicate' (and a created character's vault under 'skip') — fall
        // through to create a freshly-named, freshly-id'd mount point (the
        // archive id is already taken, so it can't be reused).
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
      // A host-path store arrives switched off: it is not scanned, and nothing
      // reads the folder it names (`storeOutOfSight`, `never-opened`), until the
      // operator has seen where it points and unfrozen it.
      const hostPath = isHostPathStore(mp);
      if (hostPath) {
        moduleLogger.debug('Importing host-path store disabled', {
          sourceMountPointId: mp.id,
          mountType: mp.mountType,
          basePath: mp.basePath,
        });
        warnings.push(
          `Document store "${name}" points at a folder on this machine (${mp.basePath || 'no path'}) and was imported frozen. Nothing in the folder can be read yet: check its path, and unfreeze the store in the Scriptorium to open it.`
        );
      }
      // Quilltap General, Uploads and Lantern Backgrounds are never frozen by a file.
      const builtIn = !hostPath && mp.enabled === false && createOptions?.id !== undefined && builtInStoreName(createOptions.id) !== null;
      const created = await globalRepos.docMountPoints.create(
        {
          name,
          basePath: hostPath ? mp.basePath : '',
          mountType: mp.mountType,
          storeType: mp.storeType ?? 'documents',
          includePatterns: mp.includePatterns,
          excludePatterns: mp.excludePatterns,
          enabled: hostPath ? false : mp.enabled || builtIn,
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
      if (builtIn) {
        moduleLogger.debug('A built-in store came frozen in the file, and was imported open', { mountPointId: created.id });
        warnings.push(builtInOpenedWarning(name));
      } else if (!hostPath && mp.enabled === false) {
        moduleLogger.debug('Imported a store that the file says is frozen', { mountPointId: created.id });
        warnings.push(`Document store "${name}" was frozen where it was exported, so it is frozen here too. It can be read and searched. Nothing can be saved in it, and a character or project that keeps its files there cannot be edited, until you unfreeze it in the Scriptorium.`);
      }
      if (createdVaultForCharacter) {
        moduleLogger.debug('Created a new vault for an imported character instead of using the leftover store', {
          sourceMountPointId: mp.id,
          mountPointId: created.id,
          characterId: createdVaultForCharacter,
        });
      }
      idMap.set(mp.id, created.id);
      idMaps.writtenRows.add(created.id);
      overwrites.count(created.id, 'mountPoints', created.id);
    } catch (error) {
      const msg = getErrorMessage(error);
      warnings.push(`Failed to import mount point "${mp.name ?? byId.get(mp.id)?.name ?? mp.id}": ${recordFailureText(error)}`);
      moduleLogger.warn('Failed to import mount point', { name: mp.name, error: msg });
    }
  }

  // A store that was here before and takes no write is left as it is, whatever
  // the file holds for it. One that is made or built here is filled all the same.
  for (const targetMountId of new Set(idMap.values())) {
    if (idMaps.writtenRows.has(targetMountId) || overwrites.has(targetMountId) || takesNothing(targetMountId)) continue;
    const holds = [folders, documents, blobs].some((records) => records.some((record) => idMap.get(record.mountPointId) === targetMountId));
    if (!holds) continue;
    if (!(await storeTakesWrites(targetMountId, 'import.documentStores'))) {
      leftAlone.add(targetMountId);
      const name = byId.get(targetMountId)?.name ?? targetMountId;
      moduleLogger.debug('Nothing is imported into a store that takes no write', { mountPointId: targetMountId });
      // Where a delete would pass, it is the owner that is in the way.
      const ownerArchived = await storeTakesWrites(targetMountId, 'import.documentStores', 'delete');
      warnings.push(`No files were imported into the document store "${name}", because ${ownerArchived
        ? 'it belongs to an archived character. Rehydrate the character'
        : 'it is frozen or being converted. Unfreeze it, or wait for the conversion to finish,'} and import the file again.`);
      continue;
    }
    const skippedName = skippedStores.get(targetMountId);
    if (skippedName !== undefined) {
      try {
        const held = await readHeldContents(targetMountId);
        if (!held) throw new Error('the store is no longer here');
        heldByStore.set(targetMountId, held);
      } catch (error) {
        leftAlone.add(targetMountId);
        moduleLogger.warn('Nothing is imported into a store whose contents could not be read', {
          mountPointId: targetMountId, error: getErrorMessage(error),
        });
        warnings.push(`No files were imported into the document store "${skippedName}", because what it holds could not be read: ${publicErrorMessage(error)}`);
      }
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
      ], warnings, heldByStore.get(targetMountId));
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
      overwrites.handled(targetMountId);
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

    const held = heldByStore.get(targetMountId);
    if (held) {
      const existingFolderId = held.folders.get(foldStorePath(folderPath));
      if (existingFolderId !== undefined) {
        rememberFolder(existingFolderId);
        skippedRecords.folders.add(skipKey(targetMountId, folderPath));
        continue;
      }
      if (!held.inDatabase) continue;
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
      folderPath = await asPath(async () => (await room?.settle(bundledPath, 'folder')) ?? bundledPath);
      if (overwrites.has(targetMountId) || held) {
        // Asked for by its path: a store being built may have it already (made
        // for a folder below it), and a store Skip adds to may already have
        // folders above it or one somebody made meanwhile. No other failure is
        // let pass here.
        const madeId = await ensureFolderRows(targetMountId, folderPath);
        if (madeId) {
          rememberFolder(madeId);
          overwrites.count(targetMountId, 'folders', madeId);
        }
        room?.took(folderPath, 'folder');
        overwrites.handled(targetMountId);
        continue;
      }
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
          ?? await ensureFolderRows(targetMountId, parentPath);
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
      overwrites.count(targetMountId, 'folders', created.id);
    } catch (error) {
      if (!(error instanceof UnstorablePathError) && overwrites.stop(targetMountId, `"${folderPath}"`, error)) continue;
      moduleLogger.warn('Part of an imported document store was left out', { error: getErrorMessage(error) });
      warnings.push(`Failed to import folder "${folderPath}": ${recordFailureText(error)}`);
      overwrites.handled(targetMountId);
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
  const membersByExportedGroup = new Map<string, Array<{ linkId: string; relativePath: string; mountPointId: string }>>();
  const skippedGroupAnchors = new Map<string, string>();
  const addedDocuments = new Set<string>();

  for (const doc of documents) {
    const targetMountId = idMap.get(doc.mountPointId);
    if (!targetMountId || !takesDocuments(targetMountId)) continue;

    // Skip-if-present rehydrate (spec §6/F4): this link survived the prune —
    // the live row wins over the bundle's copy.
    if (options.preserveIds && doc.linkId && idMaps.preserveIdsSkips.has(doc.linkId)) {
      idMaps.storedFiles.set(doc.linkId, doc.linkId);
      continue;
    }

    const held = heldByStore.get(targetMountId);
    try {
      // linkDocumentContent handles file + document + link in one shot. Under
      // preserveIds the bundle's carried row ids are claimed (they are only
      // honored for rows actually created — content-addressed dedup wins).
      const bundledPath = await asPath(() => bundledStorePath(doc.relativePath));
      if (held) {
        const existingLinkId = held.files.get(foldStorePath(bundledPath));
        if (existingLinkId !== undefined) {
          skipRecord('documents', targetMountId, bundledPath, doc.linkId, existingLinkId);
          if (doc.linkGroupId && !skippedGroupAnchors.has(doc.linkGroupId)) {
            skippedGroupAnchors.set(doc.linkGroupId, bundledPath);
          }
          continue;
        }
        if (!held.inDatabase) {
          skippedHostLeftOutOf(targetMountId).documents += 1;
          continue;
        }
      }
      const room = await roomIn(doc.mountPointId, targetMountId);
      const relativePath = await asPath(async () => (await room?.settle(bundledPath, 'file')) ?? bundledPath);
      // An Atlas or Inventory file's glyph SVG is cleaned on the way in; a
      // changed file is hashed and measured afresh.
      // A vault's memory digest names its subject by id, which may be new here.
      const content = readdressCommonplaceFile(
        bundledPath,
        withImportedItemFileGlyph(bundledPath, doc.content, warnings),
        (id) => idMaps.characters.get(id),
      );
      const changed = content !== doc.content;
      const written = await globalRepos.docMountFileLinks.linkDocumentContent({
        mountPointId: targetMountId,
        relativePath,
        fileName: bundledNameAt(doc.fileName, bundledPath, relativePath),
        folderId: resolveTargetFolderId(doc.folderId, relativePath, targetMountId),
        fileType: doc.fileType,
        content,
        contentSha256: changed ? sha256OfString(content) : doc.contentSha256,
        plainTextLength: changed ? content.length : doc.plainTextLength,
        fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
        ...bundledFacts(doc, relativePath),
        ...flagsToClose(relativePath, bundledClosedAs(doc)),
        createOnly: held ? true : undefined,
        ...(options.preserveIds
          ? { fileId: doc.fileId ?? undefined, linkId: doc.linkId ?? undefined }
          : {}),
      });
      if ('pathTaken' in written) {
        skipRecord('documents', targetMountId, relativePath, doc.linkId);
        if (doc.linkGroupId && !addedDocuments.has(skipKey(targetMountId, relativePath)) && !skippedGroupAnchors.has(doc.linkGroupId)) {
          skippedGroupAnchors.set(doc.linkGroupId, relativePath);
        }
        continue;
      }
      const { link } = written;
      addedDocuments.add(skipKey(targetMountId, relativePath));
      room?.took(relativePath, 'file');
      if (doc.linkId) {
        overwrites.landed(targetMountId, doc.linkId, link.id);
      }
      if (doc.linkGroupId) {
        const existing = membersByExportedGroup.get(doc.linkGroupId);
        const member = { linkId: link.id, relativePath, mountPointId: targetMountId };
        if (existing) existing.push(member);
        else membersByExportedGroup.set(doc.linkGroupId, [member]);
      }
      overwrites.count(targetMountId, 'documents', link.id);
      overwrites.handled(targetMountId);
    } catch (error) {
      if (!(error instanceof UnstorablePathError) && overwrites.stop(targetMountId, `"${doc.relativePath}"`, error)) continue;
      moduleLogger.warn('Part of an imported document store was left out', { error: getErrorMessage(error) });
      warnings.push(`Failed to import document "${doc.relativePath}": ${recordFailureText(error)}`);
      overwrites.handled(targetMountId);
    }
  }

  // A group whose other members fell outside the export's scope arrives with a
  // single member and is simply left un-linked — a group of one is not a link.
  for (const [exportedGroupId, members] of membersByExportedGroup) {
    // The links of a store whose overwrite has stopped are about to go.
    const added = members.filter(({ mountPointId }) => !takesNothing(mountPointId));
    const here = skippedGroupAnchors.get(exportedGroupId);
    if (here !== undefined) {
      for (const member of added) {
        warnings.push(`"${member.relativePath}" was a hard link of "${here}" and was not linked again, so they are now separate files: "${here}" was here already and is left as it is.`);
      }
    }
    const [anchor, ...rest] = added;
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
        const what = `the hard link "${member.relativePath}"`;
        const stopped = [anchor, member].filter(({ mountPointId }) => overwrites.stop(mountPointId, what, error));
        if (stopped.length > 0) break;
        moduleLogger.warn('A hard link of an imported document store could not be made again', { ...where, error: getErrorMessage(error) });
        warnSeparate(publicErrorMessage(error));
      }
    }
  }

  // Blobs — universal across mount types. The `.svg` ones written here are
  // looked at again below, once everything known of them is in place.
  const writtenSvgs: Array<{ linkId: string; mountPointId: string }> = [];
  const keptStoreUploads = new Set<string>();
  for (const blob of blobs) {
    const targetMountId = idMap.get(blob.mountPointId);
    if (!targetMountId || takesNothing(targetMountId)) continue;

    // Skip-if-present rehydrate (spec §6/F4): the avatar blob and its link
    // survived the prune — the live rows win over the bundle's copy.
    if (options.preserveIds && blob.linkId && idMaps.preserveIdsSkips.has(blob.linkId)) {
      idMaps.storedFiles.set(blob.linkId, blob.linkId);
      continue;
    }

    const held = heldByStore.get(targetMountId);
    try {
      const bundledPath = await asPath(() => bundledStorePath(blob.relativePath));
      if (held) {
        const existingLinkId = held.files.get(foldStorePath(bundledPath));
        if (existingLinkId !== undefined) {
          skipRecord('blobs', targetMountId, bundledPath, blob.linkId, existingLinkId);
          continue;
        }
        if (!held.inDatabase && !(await mayWriteKeptStoreUpload(targetMountId, bundledPath))) {
          skippedHostLeftOutOf(targetMountId).uploads.push(bundledPath);
          continue;
        }
      }
      const room = await roomIn(blob.mountPointId, targetMountId);
      const relativePath = await asPath(async () => (await room?.settle(bundledPath, 'file')) ?? bundledPath);
      const kept = keepsContents.get(targetMountId);
      if (kept && !(await mayWriteKeptStoreUpload(targetMountId, relativePath))) {
        kept.uploadsLeft.push(relativePath);
        continue;
      }
      const data = Buffer.from(blob.dataBase64, 'base64');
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
        createOnly: held ? true : undefined,
        ...flagsToClose(blob.relativePath, bundledClosedAs(blob)),
        ...(options.preserveIds
          ? {
              fileId: blob.fileId ?? undefined,
              linkId: blob.linkId ?? undefined,
              blobId: blob.blobId ?? undefined,
            }
          : {}),
      });
      if ('pathTaken' in created) {
        skipRecord('blobs', targetMountId, relativePath, blob.linkId);
        continue;
      }
      room?.took(relativePath, 'file');
      if (blob.linkId) {
        overwrites.landed(targetMountId, blob.linkId, created.linkId);
      }
      if (kept) keptStoreUploads.add(created.linkId);
      if (isSvgFilePath(blob.relativePath)) writtenSvgs.push({ linkId: created.linkId, mountPointId: targetMountId });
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
          if (overwrites.has(targetMountId)) throw error;
          // The file itself is in.
          moduleLogger.warn('The extracted text of an imported file was left out', { linkId: created.linkId, error: getErrorMessage(error) });
          warnings.push(`Imported "${blob.relativePath}" without the text that was read from it: ${publicErrorMessage(error)}`);
        }
      }
      overwrites.count(targetMountId, 'blobs', created.linkId);
      overwrites.handled(targetMountId);
    } catch (error) {
      if (!(error instanceof UnstorablePathError) && overwrites.stop(targetMountId, `"${blob.relativePath}"`, error)) continue;
      moduleLogger.warn('Part of an imported document store was left out', { error: getErrorMessage(error) });
      warnings.push(`Failed to import blob "${blob.relativePath}": ${recordFailureText(error)}`);
      overwrites.handled(targetMountId);
    }
  }

  // Link meta and subjects (4.18 bundles): what each document or blob is,
  // beside the link this import wrote for it. Only a link this import wrote
  // (or a rehydrate kept) takes meta; one whose store was skipped is left as
  // it is here.
  // A store being built takes its own first: when they cannot be written, it stops.
  const ofBuilds = new Set<ExportedDocumentStoreLinkMeta>();
  for (const { builtId, sourceLinkIds } of overwrites.open()) {
    const records = linkMeta.filter((record) => sourceLinkIds.has(record.linkId));
    for (const record of records) ofBuilds.add(record);
    overwrites.countLinkMeta(builtId, await importStoreLinkMeta(records, idMaps, warnings, keptStoreUploads,
      (error) => overwrites.stop(builtId, 'the details of its files', error)));
  }
  counts.linkMeta += await importStoreLinkMeta(linkMeta.filter((record) => !ofBuilds.has(record)), idMaps, warnings, keptStoreUploads);

  // Everything the file holds is in place. From here on `idMap` leads to the
  // stores that were here.
  await overwrites.finish((sourceId) =>
    [folders, documents, blobs].reduce((held, records) => held + records.filter((record) => record.mountPointId === sourceId).length, 0));

  for (const [mountPointId, { name, bundledInDatabase, uploadsLeft }] of keepsContents) {
    // Listed again as a store in the database, whose contents took their place.
    if (idMaps.writtenRows.has(mountPointId)) continue;
    warnings.push(keptContentsWarning(name, bundledInDatabase));
    if (uploadsLeft.length > 0) warnings.push(keptUploadsWarning(name, uploadsLeft));
  }

  for (const [mountPointId, held] of heldByStore) {
    const name = skippedStores.get(mountPointId) ?? mountPointId;
    if (!held.inDatabase) {
      const leftOut = skippedHostLeftOut.get(mountPointId);
      if (leftOut && leftOut.documents > 0) warnings.push(skippedFolderDocumentsWarning(name, leftOut.documents));
      if (leftOut && leftOut.uploads.length > 0) warnings.push(keptUploadsWarning(name, leftOut.uploads));
    }
    const prefix = `${mountPointId}\0`;
    const countIn = (set: ReadonlySet<string>) => {
      let n = 0;
      for (const key of set) if (key.startsWith(prefix)) n += 1;
      return n;
    };
    moduleLogger.debug('Added missing records to a skipped document store', {
      mountPointId,
      skippedFolders: countIn(skippedRecords.folders),
      skippedDocuments: countIn(skippedRecords.documents),
      skippedBlobs: countIn(skippedRecords.blobs),
    });
  }
  counts.skippedStores = skippedStores.size;
  counts.skippedFolders = skippedRecords.folders.size;
  counts.skippedDocuments = skippedRecords.documents.size;
  counts.skippedBlobs = skippedRecords.blobs.size;

  // A bundle made before 5.0 carries every `.svg` as a blob. The ones that are
  // plain text become documents here, as the upgrade makes them: its migration
  // will not run again for these (#1002). The bytes, the link's id and its
  // dates stay as the bundle has them. `counts.blobs` counts what the bundle
  // carried, however it is kept.
  const svgs = await convertWrittenSvgBlobs(writtenSvgs.filter(({ mountPointId }) => !takesNothing(mountPointId)).map(({ linkId }) => linkId));
  const svgWarning = svgConversionWarning(svgs.failed);
  if (svgWarning) warnings.push(`${svgWarning}.`);

  // Project ↔ mount-point links — remap both IDs through the respective
  // maps. Projects are imported earlier in the pipeline so idMaps.projects
  // is already populated by the time we get here. Skip any link whose
  // project or mount point didn't survive the import. A link whose two ends
  // were both here already is left as it is here.
  const existingLinks = projectLinks.length > 0
    ? await globalRepos.projectDocMountLinks.findAll()
    : [];
  const existingLinkKeys = new Set(
    existingLinks.map(l => `${l.projectId}::${l.mountPointId}`)
  );
  let leftAloneLinks = 0;
  for (const link of projectLinks) {
    const targetMountId = idMap.get(link.mountPointId);
    const targetProjectId = idMaps.projects.get(link.projectId);
    if (!targetMountId || !targetProjectId) {
      continue;
    }
    if (!idMaps.writtenRows.has(targetMountId) && !idMaps.writtenRows.has(targetProjectId)) {
      leftAloneLinks++;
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
  if (projectLinks.length > 0) {
    moduleLogger.debug('Project mount-point links processed', {
      total: projectLinks.length,
      linked: counts.projectLinks,
      leftAlone: leftAloneLinks,
    });
  }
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
 * does not fit the schema is skipped with a warning. `stop` is asked first when
 * they cannot be written, and answers whether it has dealt with that.
 */
async function importStoreLinkMeta(
  records: readonly ExportedDocumentStoreLinkMeta[],
  idMaps: IdMappingState,
  warnings: string[],
  writtenOver: ReadonlySet<string>,
  stop: (error: unknown) => boolean = () => false,
): Promise<number> {
  if (records.length === 0) return 0;
  const meta: DocMountLinkMeta[] = [];
  const subjects: DocMountLinkSubject[] = [];
  let unmapped = 0;
  let malformed = 0;
  for (const record of records) {
    // A file moved out of an archived vault, or already in a store Skip added
    // to, is as the person left it, tags and all.
    if (idMaps.movedOutLinks?.has(record.linkId) || idMaps.linksLeftAlone?.has(record.linkId)) continue;
    const linkId = record.linkId ? idMaps.storedFiles.get(record.linkId) : undefined;
    if (!linkId) {
      unmapped++;
      continue;
    }
    const parsed = DocMountLinkMetaSchema.safeParse({
      ...record.meta,
      linkId,
      tags: mapTagIds(record.meta?.tags ?? [], (tagId) => idMaps.tags.get(tagId) ?? tagId),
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
      if (stop(error)) return 0;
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
