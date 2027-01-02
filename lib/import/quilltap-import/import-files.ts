/**
 * Importer for the general file library: each stored file's bytes written
 * back through the same storage bridges the backup restore uses, with its
 * meta, subjects and caption beside the new link: the link is the record
 * (refactor 4.17 Phase 8 part 2 stopped writing `files` rows; a project-less
 * file filed under a folder lands under `imported/<folder>/`, so its link's
 * path keeps the folder). The `folders` a `files` export carried
 * before 4.17 (rows of the legacy folders table, since dropped) are ignored by
 * the caller.
 *
 * Two record shapes, one path (refactor 4.17 file identity §5.9): a 4.18
 * bundle's `library_file` records (a link with its meta and subjects, keyed
 * by link id) and an older bundle's `file` records (a `files` row, keyed by
 * `files.id`) are each read into an {@link IncomingStoredFile} and brought in
 * by {@link importIncomingStoredFile}. Either way the bundle's id for the file
 * maps to the link this import wrote, in `idMaps.storedFiles`, which the
 * reference remap reads, so a pre-cutover bundle's attachments and avatars
 * arrive as link ids.
 *
 * Two rules drive everything here:
 *
 *  1. **`storageKey` never transfers.** The exporting instance's key points
 *     into its own storage (commonly `mount-blob:<mountPointId>:<blobId>`,
 *     naming a row in *that* instance's mount-index database). We discard it
 *     and record whatever key our own upload bridge hands back. The exported
 *     value survives as `_sourceStorageKey` provenance and nothing reads it.
 *     The same goes for `mountLinkId`, which names a link in the exporting
 *     instance's store: it is not exported, and a row this import writes
 *     records the link our own write created. The bundle's `files.id` maps to that link in
 *     `idMaps.storedFiles`, so the references a bundle carries (attachments,
 *     avatars) land as link ids (refactor 4.17 file identity §5.9).
 *  2. **Post-bridge mime/size win.** The bridges transcode bitmaps to WebP,
 *     so the archive's `mimeType`/`size` describe bytes that no longer exist
 *     once written. Recording the archive's values would re-introduce the
 *     "media_type X but bytes are Y" class of error.
 *
 * @module import/quilltap-import/import-files
 */

import { guardStoreWriteById, storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { bundledClosedAs } from '@/lib/export/closed-flags';
import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import type { ExportedFileWithBytes, ExportedLibraryFileWithBytes } from '@/lib/export/types';
import type { LegacyFileRow } from '@/lib/files/legacy-file-row';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { captionTargetOf } from '@/lib/mount-index/link-caption';
import { importCaption } from './import-caption';
import type { ImportOptions, IdMappingState } from './types';
import { insertUnderPolicy, OutcomeTally } from '@/lib/backup/insert-policy';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { mapTagIds } from '@/lib/tags/ids';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { findStoredFilesBySha256, type StoredFileRecord } from '@/lib/files/stored-file-records';
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge';
import { getUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

export interface FileImportCounts {
  files: number;
  skipped: number;
}

/**
 * Remap a file's `linkedTo` array.
 *
 * An id is kept when the import remapped it, or when it already names
 * something on this instance (a same-instance re-import, or an archive landing
 * beside entities restored earlier). Everything else is dropped: a dangling id
 * is not inert — `lib/cascade-delete.ts` reads `linkedTo` to decide whether a
 * file is still referenced, so a ghost reference can keep a genuinely orphaned
 * file alive forever.
 *
 * Message ids are the common companion of a chat id in the same array
 * (`lib/chat-files.ts` writes `[chatId, messageId]`), so once a chat resolves we
 * check its message ids too rather than dropping the attachment's finer link.
 */
async function remapLinkedTo(
  linkedTo: string[],
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  messageIdCache: Map<string, Set<string>>
): Promise<{ kept: string[]; dropped: string[] }> {
  const kept: string[] = [];
  const dropped: string[] = [];
  const resolvedChatIds: string[] = [];
  /** Source ids of the imported chats named in this array. */
  const sourceChatIds: string[] = [];
  const unresolved: string[] = [];

  for (const id of linkedTo) {
    const mapped =
      idMaps.characters.get(id) ??
      idMaps.chats.get(id) ??
      idMaps.projects.get(id) ??
      idMaps.groups.get(id);
    if (mapped) {
      kept.push(mapped);
      if (idMaps.chats.get(id)) {
        resolvedChatIds.push(mapped);
        sourceChatIds.push(id);
      }
      continue;
    }

    if (await repos.chats.findById(id)) {
      kept.push(id);
      resolvedChatIds.push(id);
      continue;
    }
    // Raw rows: one whose store cannot be read is here all the same.
    if ((await repos.characters.findByIdRaw(id)) || (await repos.projects.findByIdRaw(id))) {
      kept.push(id);
      continue;
    }
    unresolved.push(id);
  }

  for (const id of unresolved) {
    // A message reminted with its chat (bug 228) resolves through that chat's
    // own map, which holds only messages whose insert succeeded.
    const reminted = sourceChatIds
      .map((chatId) => idMaps.messages.get(chatId)?.get(id))
      .find((newId): newId is string => Boolean(newId));
    if (reminted) {
      kept.push(reminted);
      continue;
    }

    let matched = false;
    for (const chatId of resolvedChatIds) {
      let messageIds = messageIdCache.get(chatId);
      if (!messageIds) {
        const events = await repos.chats.getMessages(chatId);
        messageIds = new Set(events.map((event) => event.id));
        messageIdCache.set(chatId, messageIds);
      }
      if (messageIds.has(id)) {
        kept.push(id);
        matched = true;
        break;
      }
    }
    if (!matched) dropped.push(id);
  }

  return { kept, dropped };
}

/**
 * A stored file as the importer brings it in, read from either record shape.
 */
export interface IncomingStoredFile {
  /** Which record it came from. */
  shape: 'library_file' | 'file';
  /** The bundle's id for it: a link id (`library_file`) or a `files.id` (`file`). */
  bundleId: string;
  /** The name to write it under. */
  fileName: string;
  /** The MIME type the bundle gives (the bridge may transcode). */
  mimeType: string;
  /** Base64 bytes; absent when the bundle carried none. */
  dataBase64?: string;
  bytesMissing: boolean;
  /** The bundle's project id for a file filed for a project. */
  projectId: string | null;
  /** The folder inside a project's store (`/`-delimited, `/` at the root). */
  folderPath: string;
  /** The caption, when there is one. */
  description: string | null;
  /** The `files`-row fields the link's meta is made from, as the bundle gives them. */
  meta: Pick<
    LegacyFileRow,
    | 'category'
    | 'source'
    | 'width'
    | 'height'
    | 'generationPrompt'
    | 'generationModel'
    | 'generationRevisedPrompt'
    | 'generationKey'
    | 'generationModeration'
  >;
  /** Tag ids, as the bundle gives them. */
  tags: string[];
  /** Subject ids (`linkedTo`), as the bundle gives them. */
  subjects: string[];
  /**
   * For a file Quilltap had re-filed under `recovered/`, `restored/` or
   * `imported/`: the folder it was filed under before (the meta's
   * `refiledFromFolder`, 4.19 on). `library_file` records only.
   */
  refiledFromFolder?: string | null;
  /** What closes the file to characters when its text would not say so ({@link bundledClosedAs}). */
  closedAs?: DocumentPolicy;
}

/**
 * The meta and subjects a stored file's link takes: the row-shaped fields
 * (`linkMetaFromFileRow`), the remapped tags and subjects, and a re-filed
 * file's recorded folder. Null for a category with no home beside a link.
 */
function linkMetaWriteFor(file: IncomingStoredFile, tags: string[], subjects: string[]) {
  const write = linkMetaFromFileRow({ ...file.meta, tags, linkedTo: subjects });
  if (!write) return null;
  return file.refiledFromFolder
    ? { ...write, meta: { ...write.meta, refiledFromFolder: file.refiledFromFolder } }
    : write;
}

/** A 4.18 bundle's `library_file` record, as an {@link IncomingStoredFile}. */
function incomingFromLibraryFile(file: ExportedLibraryFileWithBytes): IncomingStoredFile {
  return {
    shape: 'library_file',
    bundleId: file.id,
    // The name it had in its store, a rename included.
    fileName: file.fileName,
    mimeType: file.mimeType,
    dataBase64: file.dataBase64,
    bytesMissing: !!file._bytesMissing,
    projectId: file.projectId ?? null,
    folderPath: file.folder ? `/${file.folder}/` : '/',
    description: file.description || null,
    meta: {
      category: file.meta.category,
      source: file.meta.source,
      width: file.meta.width ?? null,
      height: file.meta.height ?? null,
      generationPrompt: file.meta.generationPrompt ?? null,
      generationModel: file.meta.generationModel ?? null,
      generationRevisedPrompt: file.meta.generationRevisedPrompt ?? null,
      generationKey: file.meta.generationKey ?? null,
      generationModeration: file.meta.generationModeration ?? null,
    },
    tags: [...(file.meta.tags ?? [])],
    subjects: [...(file.subjects ?? [])],
    refiledFromFolder: file.meta.refiledFromFolder ?? null,
    closedAs: bundledClosedAs(file),
  };
}

/** An older bundle's `file` record (a `files` row), as an {@link IncomingStoredFile}. */
function incomingFromLegacyFile(file: ExportedFileWithBytes): IncomingStoredFile {
  return {
    shape: 'file',
    bundleId: file.id,
    fileName: file.originalFilename,
    mimeType: file.mimeType,
    dataBase64: file.dataBase64,
    bytesMissing: !!file._bytesMissing,
    projectId: file.projectId ?? null,
    folderPath: file.folderPath || '/',
    description: file.description ?? null,
    meta: {
      category: file.category,
      source: file.source,
      width: file.width ?? null,
      height: file.height ?? null,
      generationPrompt: file.generationPrompt ?? null,
      generationModel: file.generationModel ?? null,
      generationRevisedPrompt: file.generationRevisedPrompt ?? null,
      generationKey: file.generationKey ?? null,
      generationModeration: file.generationModeration ?? null,
    },
    tags: [...(file.tags ?? [])],
    subjects: [...(file.linkedTo ?? [])],
  };
}

/**
 * What already holds the bundle's file here: for a `library_file`, the link
 * with its id (a re-import of this instance's own export); for an older
 * bundle's `file` record, the live link its retired `files.id` was
 * re-addressed to (the link alias the 4.17 reference rewrite, the start-up
 * filing or a restore recorded), so re-importing an old `.qtap` into the
 * instance it came from finds the file it already has. Null when nothing
 * does: the file is written afresh, and its id maps to the new link through
 * `idMaps.storedFiles`.
 */
interface ExistingStoredFile {
  /** The id the insert policy keys on: the bundle's id. */
  id: string;
  /** The link that holds it here. */
  linkId: string;
  /** The content hash of that link's bytes. */
  sha256: string | null;
  /** The link itself, with its caption. */
  link: DocMountFileLinkWithContent;
}

/** What already holds the bundle's file here (see {@link ExistingStoredFile}), or null. */
async function findExistingStoredFile(
  file: IncomingStoredFile,
  repos: RepositoryContainer,
): Promise<ExistingStoredFile | null> {
  const linkId = file.shape === 'library_file'
    ? file.bundleId
    : await repos.docMountLinkAliases.findLinkIdByLegacyFileId(file.bundleId);
  if (!linkId) return null;
  // An alias whose link was deleted since names nothing: the read is the check.
  const link = await repos.docMountFileLinks.findByIdWithContent(linkId);
  if (!link) {
    if (file.shape === 'file') {
      moduleLogger.debug('An older file record\'s alias names a link that is gone', { bundleId: file.bundleId, linkId });
    }
    return null;
  }
  if (file.shape === 'file') {
    moduleLogger.debug('An older file record is already here through its alias', { bundleId: file.bundleId, linkId: link.id });
  }
  return { id: file.bundleId, linkId: link.id, sha256: link.sha256, link };
}

/**
 * The project here a file filed for a project lands in: the one this import
 * mapped its project to, or the project itself when it is already here (a
 * re-import into the instance it came from). A project that is in neither
 * place (a `files` export imported without its project) has no store to take
 * the file, so it goes to Quilltap Uploads `imported/`, with a warning.
 */
async function projectHere(
  file: IncomingStoredFile,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[],
): Promise<string | null> {
  if (!file.projectId) return null;
  const mapped = idMaps.projects.get(file.projectId);
  if (mapped) return mapped;
  if (await repos.projects.findByIdRaw(file.projectId)) return file.projectId;
  warnings.push(`File "${file.fileName}" belonged to a project that is not here; it was filed in Quilltap Uploads instead.`);
  moduleLogger.debug('A project file\'s project is not here; filing it in Uploads', { bundleId: file.bundleId, projectId: file.projectId });
  return null;
}

/** What one stored file's import did. */
interface StoredFileImportState {
  droppedSubjects: number;
  /** Files whose bytes were already stored here, so no second copy was written (#659). */
  reusedByContent: number;
  /**
   * Links this import wrote. Two records in one bundle with the same bytes
   * were two files where they came from, so neither is folded into the other.
   */
  written: Set<string>;
}

/**
 * The store a file's write would land in: the project's own store for a
 * project's file, else Quilltap Uploads. Null when that store cannot be
 * found (the write then reports why).
 */
async function targetStoreIdFor(projectId: string | null): Promise<string | null> {
  if (projectId) return (await getProjectDocumentStore(projectId))?.mountPointId ?? null;
  return (await getUserUploadsStore())?.mountPointId ?? null;
}

/**
 * A live link that already holds these exact bytes in the store the file
 * would be written to (#659): one Quilltap filed with meta first, else the
 * oldest. Null when that store does not hold the content. The bundle carries
 * the bytes as they were stored, so a file this instance (or another)
 * already holds matches by hash. A copy in another store (another project's,
 * a character's vault) is not reused: the file would then not be in its own
 * project's store, and its references would point into a store the project
 * does not own.
 */
async function findSameContent(
  sha256: string,
  targetStoreId: string,
  repos: RepositoryContainer,
  writtenHere: ReadonlySet<string>,
): Promise<StoredFileRecord | null> {
  const all = await findStoredFilesBySha256(sha256, repos);
  const records = all.filter((record) => !writtenHere.has(record.linkId) && record.link.mountPointId === targetStoreId);
  if (records.length === 0 && all.length > 0) {
    moduleLogger.debug('Imported file\'s bytes are stored only in other stores; writing a copy into its own', {
      targetStoreId,
      linksWithHash: all.length,
    });
  }
  return records.find((record) => record.meta) ?? records[0] ?? null;
}

/**
 * Bring one stored file in under the insert policy, from either record shape:
 *
 * - **created** (nothing holds it here, or `duplicate`): the bytes go through
 *   the bridges (`writeLibraryFileBytes`: a project's file into the mapped
 *   project's store under its folder, everything else into Quilltap Uploads
 *   `imported/`, under `imported/<folder>/` when it was filed under a folder)
 *   with the link's meta, subjects and caption; no `files` row; the bundle's
 *   id maps to the new link.
 * - **skip**: the stored file here stays as it is; the bundle's id maps to
 *   the link that holds it.
 * - **overwrite**: the link that holds it (a `library_file`'s own link, or
 *   the link an older `file` record's alias names) keeps its id and its
 *   bytes: its meta and caption are replaced by the bundle's and the
 *   bundle's subjects are added. Bytes that differ are kept as they are
 *   here, with a warning.
 */
async function importIncomingStoredFile(
  file: IncomingStoredFile,
  options: ImportOptions,
  repos: RepositoryContainer,
  idMaps: IdMappingState,
  warnings: string[],
  messageIdCache: Map<string, Set<string>>,
  state: StoredFileImportState,
) {
  const tags = mapTagIds(file.tags, (tagId) => idMaps.tags.get(tagId) ?? tagId);
  const subjectsOf = async () => {
    const { kept, dropped } = await remapLinkedTo(file.subjects, idMaps, repos, messageIdCache);
    state.droppedSubjects += dropped.length;
    return kept;
  };

  const outcome = await insertUnderPolicy<ExistingStoredFile>({
    kind: 'file',
    label: file.fileName,
    incomingId: file.bundleId,
    strategy: options.conflictStrategy,
    // A link id cannot be chosen at write time, and no `files` row keeps the
    // bundle's id any more: the bundle's id maps to the new link instead.
    preserveIds: false,
    findExisting: () => findExistingStoredFile(file, repos),
    overwrite: {
      update: async (existing: ExistingStoredFile) => {
        const linkId = existing.linkId;
        // The file is here whatever becomes of its details below.
        idMaps.storedFiles.set(file.bundleId, linkId);
        await guardStoreWriteById(existing.link.mountPointId, 'write', { door: 'import.overwriteStoredFile', relativePath: existing.link.relativePath });
        const kept = await subjectsOf();
        const write = linkMetaWriteFor(file, tags, kept);
        if (write) {
          await repos.docMountLinkMeta.upsertLinkMeta(linkId, { meta: write.meta });
          if (write.subjects.length > 0) await repos.docMountLinkMeta.addSubjects(linkId, write.subjects);
        }
        // The bundle's caption too, on the link.
        if (file.description && file.description !== existing.link.description) {
          const target = await captionTargetOf(existing.link, repos);
          if (target) await importCaption(target, { name: file.fileName, description: file.description }, repos, warnings);
        }
        const theirs = file.dataBase64 ? sha256OfBuffer(Buffer.from(file.dataBase64, 'base64')) : null;
        if (theirs && existing.sha256 && theirs !== existing.sha256) {
          warnings.push(`File "${file.fileName}" is already here with other contents; its contents were kept and its details overwritten.`);
        }
        moduleLogger.debug('Overwrote a stored file\'s meta in place', { linkId, subjects: kept.length });
      },
    },
    create: async () => {
      const bytes = Buffer.from(file.dataBase64 as string, 'base64');
      const kept = await subjectsOf();

      const projectId = await projectHere(file, idMaps, repos, warnings);

      // The same bytes already stored in the store this file would land in (a
      // Document Stores bundle imported first, another instance's export of
      // the same file): use that link rather than file a second copy (#659).
      // `duplicate` asks for copies, so it always writes. The bundle's meta
      // and caption fill a link that has none, or replace them under
      // `overwrite` (an empty caption replaces nothing); its subjects are added
      // either way.
      const targetStoreId = options.conflictStrategy !== 'duplicate' ? await targetStoreIdFor(projectId) : null;
      if (targetStoreId) {
        const same = await findSameContent(sha256OfBuffer(bytes), targetStoreId, repos, state.written);
        if (same) {
          idMaps.storedFiles.set(file.bundleId, same.linkId);
          if (!(await storeTakesWrites(same.link.mountPointId, 'import.reuseStoredFile'))) {
            state.reusedByContent += 1;
            moduleLogger.debug('An imported file is here in a store that takes no write; its details stay out', { bundleId: file.bundleId, linkId: same.linkId });
            warnings.push(`File "${file.fileName}" is already here. Its details were not imported, because its document store is frozen or being converted.`);
            return { id: same.linkId };
          }
          const write = linkMetaWriteFor(file, tags, kept);
          if (write && (!same.meta || options.conflictStrategy === 'overwrite')) {
            await repos.docMountLinkMeta.upsertLinkMeta(same.linkId, { meta: write.meta });
          }
          if (write && write.subjects.length > 0) await repos.docMountLinkMeta.addSubjects(same.linkId, write.subjects);
          const replaceCaption = options.conflictStrategy === 'overwrite' && file.description !== same.link.description;
          if (file.description && (!same.link.description || replaceCaption)) {
            const target = await captionTargetOf(same.link, repos);
            if (target) await importCaption(target, { name: file.fileName, description: file.description }, repos, warnings);
          }
          state.reusedByContent += 1;
          moduleLogger.debug('Imported file is already stored here; using the link that holds it', {
            bundleId: file.bundleId,
            linkId: same.linkId,
            mountPointId: same.link.mountPointId,
            hadMeta: same.meta !== null,
          });
          return { id: same.linkId };
        }
      }

      // Same two bridges the backup restore uses: project-bound files land in
      // their project's own store under their folder, everything else in the
      // Quilltap Uploads mount under `imported/`, and under `imported/<folder>/`
      // when the bundle filed it under a folder (`keepFolderInUploads`): the
      // folder lives on the link's path, where `filedFolderPaths` reads it
      // back (a project-less story background stays one). The meta,
      // (remapped) subjects and caption ride with the bytes and land beside
      // the new link (refactor 4.17 Phases 7 and 10). No `files` row (Phase 8
      // part 2): the link is the record.
      const { sizeBytes, linkId } = await writeLibraryFileBytes({
        filename: file.fileName,
        content: bytes,
        contentType: file.mimeType,
        projectId,
        folderPath: file.folderPath,
        subfolder: 'imported',
        keepFolderInUploads: true,
        ...(file.description ? { description: file.description } : {}),
        ...(file.closedAs ? { closedAs: file.closedAs } : {}),
        ...linkMetaWriteFor(file, tags, kept),
      });

      // The bundle's id for this file now names the link this write made:
      // references follow it (idMaps.storedFiles).
      idMaps.storedFiles.set(file.bundleId, linkId);
      state.written.add(linkId);
      moduleLogger.debug('Imported a stored file', {
        shape: file.shape,
        fileName: file.fileName,
        sizeBytes,
        linkId,
        subjects: kept.length,
        folderPath: file.folderPath,
      });
      // The stored file is the link.
      return { id: linkId };
    },
    warnings,
  });

  if (outcome.status === 'skipped' && !idMaps.storedFiles.has(file.bundleId)) {
    // What is already here kept its place: the bundle's references to it
    // follow the link that holds it.
    const existing = await findExistingStoredFile(file, repos);
    const linkId = existing?.linkId ?? null;
    if (linkId) idMaps.storedFiles.set(file.bundleId, linkId);
    moduleLogger.debug('Skipped file keeps the link that holds it', { shape: file.shape, bundleId: file.bundleId, linkId });
  }
  return outcome;
}

/**
 * Import the file library from either shape (see the module note). Files
 * whose bytes never made it into the archive (`_bytesMissing`) are skipped
 * outright — a stored file with no content is a broken thumbnail waiting to
 * happen.
 */
export async function importFiles(
  files: ExportedFileWithBytes[],
  options: ImportOptions,
  repos: RepositoryContainer,
  idMaps: IdMappingState,
  warnings: string[],
  libraryFiles: ExportedLibraryFileWithBytes[] = [],
  /**
   * Chat id → the message ids it will hold, for the chats this import is still
   * to replace. Without it a file's link to a message that only the bundle's
   * copy has would be dropped as unknown.
   */
  incomingMessageIds: ReadonlyMap<string, Set<string>> = new Map(),
): Promise<FileImportCounts> {
  const incoming = [
    ...libraryFiles.map(incomingFromLibraryFile),
    ...files.map(incomingFromLegacyFile),
  ];
  moduleLogger.debug('Importing file library', {
    libraryFiles: libraryFiles.length,
    legacyFiles: files.length,
    conflictStrategy: options.conflictStrategy,
  });

  const tally = new OutcomeTally();
  const state: StoredFileImportState = { droppedSubjects: 0, reusedByContent: 0, written: new Set<string>() };
  const messageIdCache = new Map<string, Set<string>>(incomingMessageIds);

  for (const file of incoming) {
    try {
      if (file.bytesMissing || !file.dataBase64) {
        warnings.push(
          `File "${file.fileName}" was exported without its contents and was skipped.`
        );
        tally.add({ status: 'skipped' });
        continue;
      }
      tally.add(await importIncomingStoredFile(file, options, repos, idMaps, warnings, messageIdCache, state));
    } catch (error) {
      warnings.push(
        `Failed to import file "${file.fileName}": ${
          publicErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to import file', {
        shape: file.shape,
        bundleId: file.bundleId,
        error: getErrorMessage(error),
      });
      tally.add({ status: 'failed' });
    }
  }

  if (state.droppedSubjects > 0) {
    warnings.push(
      `${state.droppedSubjects} file link(s) pointed at entities that are not present on this instance and were dropped.`
    );
  }

  if (state.reusedByContent > 0) {
    warnings.push(
      `${state.reusedByContent} file(s) were already stored here with the same contents; the stored copy was used instead of saving another.`
    );
  }

  moduleLogger.debug('File library import complete', {
    imported: tally.written,
    reusedByContent: state.reusedByContent,
    skipped: tally.skipped,
    failed: tally.failed,
    droppedLinks: state.droppedSubjects,
  });

  return { files: tally.written, skipped: tally.skipped + tally.failed };
}
