/**
 * Importer for the general file library: each stored file's bytes written
 * back through the same storage bridges the backup restore uses, with its
 * meta, subjects and caption beside the new link, and then (while `files`
 * rows are still written, until refactor 4.17 Phase 8 part 2) its metadata
 * row. The `folders` a `files` export carried before 4.17 (rows of the legacy
 * folders table, since dropped) are ignored by the caller.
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
 *     instance's store: it is not exported, and the row records the link our
 *     own write created. The bundle's `files.id` maps to that link in
 *     `idMaps.storedFiles`, so the references a bundle carries (attachments,
 *     avatars) land as link ids (refactor 4.17 file identity §5.9).
 *  2. **Post-bridge mime/size win.** The bridges transcode bitmaps to WebP,
 *     so the archive's `mimeType`/`size` describe bytes that no longer exist
 *     once written. Recording the archive's values would re-introduce the
 *     "media_type X but bytes are Y" class of error.
 *
 * @module import/quilltap-import/import-files
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import type { ExportedFileWithBytes, ExportedLibraryFileWithBytes } from '@/lib/export/types';
import type { FileEntry } from '@/lib/schemas/file.types';
import { isTextDocumentFileType } from '@/lib/schemas/mount-index.types';
import type { ImportOptions, IdMappingState } from './types';
import { insertUnderPolicy, OutcomeTally } from '@/lib/backup/insert-policy';
import { linkIdForFileRow } from '@/lib/files/stored-file-ref';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { getErrorMessage } from '@/lib/error-utils';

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
    if ((await repos.characters.findById(id)) || (await repos.projects.findById(id))) {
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
    FileEntry,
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
  /** Whether the content is plain text (the row's `isPlainText`). */
  isPlainText?: boolean;
  /** A pre-4.18 row's sync status, kept on the row it becomes. */
  fileStatus?: FileEntry['fileStatus'];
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
    isPlainText: isTextDocumentFileType(file.fileType),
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
    isPlainText: file.isPlainText,
    fileStatus: file.fileStatus,
  };
}

/**
 * What already holds the bundle's file here: for a `library_file`, the link
 * with its id (a re-import of this instance's own export); for a `file`, the
 * row with its id, named by the link it records or its alias. Null when
 * nothing does.
 */
interface ExistingStoredFile {
  /** The id the insert policy keys on: the bundle's id. */
  id: string;
  /** The link that holds it here, when one does. */
  linkId: string | null;
  /** The content hash of that link's bytes, when known. */
  sha256: string | null;
  /** That link's content (`doc_mount_files.id`) and caption, for a `library_file`. */
  contentId: string | null;
  description: string | null;
  /** The `files` row with the bundle's id (`file` shape only). */
  row: FileEntry | null;
}

/** For a `library_file`: the link with the bundle's id here (a re-import of this instance's own export). */
async function findExistingLink(
  file: IncomingStoredFile,
  repos: RepositoryContainer,
): Promise<ExistingStoredFile | null> {
  const link = await repos.docMountFileLinks.findByIdWithContent(file.bundleId);
  return link
    ? { id: file.bundleId, linkId: link.id, sha256: link.sha256, contentId: link.fileId, description: link.description ?? null, row: null }
    : null;
}

/** For an older `file` record: the row with the bundle's id here, named by the link it records or its alias. */
async function findExistingRow(
  file: IncomingStoredFile,
  repos: RepositoryContainer,
): Promise<ExistingStoredFile | null> {
  const row = await repos.files.findById(file.bundleId);
  if (!row) return null;
  return { id: row.id, linkId: await linkIdForFileRow(row, repos), sha256: row.sha256, contentId: null, description: null, row };
}

/** What already holds the bundle's file here, by the identity its record shape has. */
function findExistingStoredFile(
  file: IncomingStoredFile,
  repos: RepositoryContainer,
): Promise<ExistingStoredFile | null> {
  return file.shape === 'library_file' ? findExistingLink(file, repos) : findExistingRow(file, repos);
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
  if (await repos.projects.findById(file.projectId)) return file.projectId;
  warnings.push(`File "${file.fileName}" belonged to a project that is not here; it was filed in Quilltap Uploads instead.`);
  moduleLogger.debug('A project file\'s project is not here; filing it in Uploads', { bundleId: file.bundleId, projectId: file.projectId });
  return null;
}

/** What one stored file's import did. */
interface StoredFileImportState {
  droppedSubjects: number;
}

/**
 * Bring one stored file in under the insert policy, from either record shape:
 *
 * - **created** (nothing holds it here, or `duplicate`): the bytes go through
 *   the bridges (`writeLibraryFileBytes`: a project's file into the mapped
 *   project's store, everything else into Quilltap Uploads `imported/`) with
 *   the link's meta, subjects and caption, then the `files` row that records
 *   that link; the bundle's id maps to the new link.
 * - **skip**: the stored file here stays as it is; the bundle's id maps to
 *   the link that holds it.
 * - **overwrite**: an older bundle's `file` record replaces the row under its
 *   id, as before 4.18 (the row is removed and written again with a fresh
 *   link). A `library_file` names the link itself, which keeps its id and its
 *   bytes: its meta and caption are replaced by the bundle's and the bundle's
 *   subjects are added. Bytes that differ are kept as they are here, with a
 *   warning.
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
  const tags = file.tags.map((tagId) => idMaps.tags.get(tagId) ?? tagId);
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
    // A link id cannot be chosen at write time: only a row keeps the bundle's id.
    preserveIds: file.shape === 'file' ? options.preserveIds : false,
    findExisting: () => findExistingStoredFile(file, repos),
    // An older bundle's row is replaced under its own id, as before 4.18.
    ...(file.shape === 'file'
      ? { remove: (existing: ExistingStoredFile) => repos.files.delete(existing.id) }
      : {
          update: async (existing: ExistingStoredFile) => {
            const linkId = existing.linkId as string;
            const kept = await subjectsOf();
            const write = linkMetaFromFileRow({ ...file.meta, tags, linkedTo: kept });
            if (write) {
              await repos.docMountLinkMeta.upsertLinkMeta(linkId, { meta: write.meta });
              if (write.subjects.length > 0) await repos.docMountLinkMeta.addSubjects(linkId, write.subjects);
            }
            // The bundle's caption too, on the link's blob.
            if (file.description && file.description !== existing.description && existing.contentId) {
              const blob = await repos.docMountBlobs.findByFileId(existing.contentId);
              if (blob) await repos.docMountBlobs.updateDescription(blob.id, file.description, linkId);
            }
            idMaps.storedFiles.set(file.bundleId, linkId);
            const theirs = file.dataBase64 ? sha256OfBuffer(Buffer.from(file.dataBase64, 'base64')) : null;
            if (theirs && existing.sha256 && theirs !== existing.sha256) {
              warnings.push(`File "${file.fileName}" is already here with other contents; its contents were kept and its details overwritten.`);
            }
            moduleLogger.debug('Overwrote a stored file\'s meta in place', { linkId, subjects: kept.length });
          },
        }),
    create: async ({ id }) => {
      const bytes = Buffer.from(file.dataBase64 as string, 'base64');
      const kept = await subjectsOf();
      const projectId = await projectHere(file, idMaps, repos, warnings);

      // Same two bridges the backup restore uses: project-bound files land in
      // their project's own store, everything else in the Quilltap Uploads
      // mount under `imported/`. The meta, (remapped) subjects and caption
      // ride with the bytes and land beside the new link (refactor 4.17
      // Phases 7 and 10).
      const {
        storageKey,
        storedMimeType,
        sizeBytes,
        sha256: storedSha256,
        linkId,
      } = await writeLibraryFileBytes({
        filename: file.fileName,
        content: bytes,
        contentType: file.mimeType,
        projectId,
        folderPath: file.folderPath,
        subfolder: 'imported',
        ...(file.description ? { description: file.description } : {}),
        ...linkMetaFromFileRow({ ...file.meta, tags, linkedTo: kept }),
      });

      // The row that records the new link, while rows are still written
      // (refactor 4.17 Phase 8 part 2 stops it). Post-bridge truth for the
      // type, size and hash, not what the archive claimed (see module header).
      // sha256 joined that rule in 4.9.0: the bridge transcodes bitmaps to
      // WebP, and a row carrying the archive's pre-transcode hash cannot be
      // joined to the mount blob it points at (bug 117).
      const row = await repos.files.create(
        {
          ...file.meta,
          originalFilename: file.fileName,
          description: file.description,
          projectId,
          folderPath: file.folderPath,
          linkedTo: kept,
          tags,
          ...(file.isPlainText !== undefined && { isPlainText: file.isPlainText }),
          ...(file.fileStatus !== undefined && { fileStatus: file.fileStatus }),
          mimeType: storedMimeType,
          size: sizeBytes,
          sha256: storedSha256,
          storageKey,
          // The link this import's write created; an archive never carries one.
          mountLinkId: linkId,
        },
        id ? { id } : undefined
      );
      // The bundle's id for this file now names the link this write made:
      // references follow it (idMaps.storedFiles).
      idMaps.storedFiles.set(file.bundleId, linkId);
      moduleLogger.debug('Imported a stored file', {
        shape: file.shape,
        fileName: file.fileName,
        sizeBytes,
        linkId,
        subjects: kept.length,
      });
      // A library file is the link; an older row is the row it became.
      return { id: file.shape === 'library_file' ? linkId : row.id };
    },
    warnings,
  });

  if (outcome.status === 'skipped' && !idMaps.storedFiles.has(file.bundleId)) {
    // What is already here kept its place: the bundle's references to it
    // follow the link that holds it (a row's recorded link or its alias).
    const existing = await findExistingStoredFile(file, repos);
    const linkId = existing?.linkId ?? (file.shape === 'file'
      ? await repos.docMountLinkAliases.findLinkIdByLegacyFileId(file.bundleId)
      : null);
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
  const state: StoredFileImportState = { droppedSubjects: 0 };
  const messageIdCache = new Map<string, Set<string>>();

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
          getErrorMessage(error)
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

  moduleLogger.debug('File library import complete', {
    imported: tally.written,
    skipped: tally.skipped,
    failed: tally.failed,
    droppedLinks: state.droppedSubjects,
  });

  return { files: tally.written, skipped: tally.skipped + tally.failed };
}
