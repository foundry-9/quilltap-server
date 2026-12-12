/**
 * Importer for the general file library: each file's bytes written back
 * through the same storage bridges the backup restore uses, and then the
 * metadata row. A file's folder is its own `folderPath`. The `folders` a
 * `files` export carried before 4.17 (rows of the legacy folders table, since
 * dropped) are ignored by the caller.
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
import type { ExportedFileWithBytes } from '@/lib/export/types';
import type { ImportOptions, IdMappingState } from './types';
import { insertUnderPolicy, OutcomeTally } from '@/lib/backup/insert-policy';
import { linkIdForFileRow } from '@/lib/files/stored-file-ref';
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
 * Import file metadata plus bytes. Files whose bytes never made it into the
 * archive (`_bytesMissing`) are skipped outright — a metadata row with no
 * content is a broken thumbnail waiting to happen.
 */
export async function importFiles(
  files: ExportedFileWithBytes[],
  options: ImportOptions,
  repos: RepositoryContainer,
  idMaps: IdMappingState,
  warnings: string[]
): Promise<FileImportCounts> {
  moduleLogger.debug('Importing file library', {
    fileCount: files.length,
    conflictStrategy: options.conflictStrategy,
  });

  const tally = new OutcomeTally();
  let droppedLinks = 0;
  const messageIdCache = new Map<string, Set<string>>();

  for (const file of files) {
    try {
      if (file._bytesMissing || !file.dataBase64) {
        warnings.push(
          `File "${file.originalFilename}" was exported without its contents and was skipped.`
        );
        tally.add({ status: 'skipped' });
        continue;
      }

      const outcome = await insertUnderPolicy<{ id: string }>({
        kind: 'file',
        label: file.originalFilename,
        incomingId: file.id,
        strategy: options.conflictStrategy,
        preserveIds: options.preserveIds,
        findExisting: () => repos.files.findById(file.id),
        // An overwrite removes the row and writes the bundle's bytes again
        // under the same id, so anything linking to the file keeps resolving.
        remove: (existing) => repos.files.delete(existing.id),
        create: async ({ id }) => {
          const bytes = Buffer.from(file.dataBase64 as string, 'base64');
          const projectId = file.projectId
            ? idMaps.projects.get(file.projectId) ?? file.projectId
            : null;

          const { kept, dropped } = await remapLinkedTo(
            file.linkedTo ?? [],
            idMaps,
            repos,
            messageIdCache
          );
          const tags = (file.tags ?? []).map((tagId) => idMaps.tags.get(tagId) ?? tagId);

          // Same two bridges the backup restore uses: project-bound files land in
          // their project's own store, everything else in the Quilltap Uploads
          // mount under `imported/`. The row's meta and its (remapped) links
          // ride with the bytes and land beside the new link (refactor 4.17
          // Phase 7).
          const {
            storageKey,
            storedMimeType,
            sizeBytes,
            sha256: storedSha256,
            linkId: mountLinkId,
          } = await writeLibraryFileBytes({
            filename: file.originalFilename,
            content: bytes,
            contentType: file.mimeType,
            projectId,
            folderPath: file.folderPath,
            subfolder: 'imported',
            ...linkMetaFromFileRow({ ...file, linkedTo: kept, tags }),
          });
          droppedLinks += dropped.length;

          const {
            id: _id,
            createdAt: _createdAt,
            updatedAt: _updatedAt,
            dataBase64: _bytes,
            _sourceStorageKey,
            _bytesMissing,
            ...fileData
          } = file;

          const created = await repos.files.create(
            {
              ...fileData,
              projectId,
              linkedTo: kept,
              tags,
              // Post-bridge truth, not what the archive claimed (see module header).
              // sha256 joined that rule in 4.9.0: the bridge transcodes bitmaps to
              // WebP, and a row carrying the archive's pre-transcode hash cannot be
              // joined to the mount blob it points at (bug 117).
              mimeType: storedMimeType,
              size: sizeBytes,
              sha256: storedSha256,
              storageKey,
              // The link this import's write created; an archive never carries one.
              mountLinkId,
            },
            id ? { id } : undefined
          );
          // The bundle's id for this file (a pre-4.17 `files.id`) now names
          // the link this write made: references follow it (idMaps.storedFiles).
          idMaps.storedFiles.set(file.id, mountLinkId);
          moduleLogger.debug('Imported file', {
            originalFilename: file.originalFilename,
            sizeBytes,
            linkId: mountLinkId,
            droppedLinkCount: dropped.length,
          });
          return created;
        },
        warnings,
      });
      tally.add(outcome);
      if (outcome.status === 'skipped' && !idMaps.storedFiles.has(file.id)) {
        // A row already here kept its place: the bundle's references to it
        // follow the link that row records.
        const existing = await repos.files.findByIdOrMountLinkId(file.id);
        const linkId = existing ? await linkIdForFileRow(existing, repos) : null;
        if (linkId) idMaps.storedFiles.set(file.id, linkId);
        moduleLogger.debug('Skipped file keeps the link its row records', { fileId: file.id, linkId });
      }
    } catch (error) {
      warnings.push(
        `Failed to import file "${file.originalFilename}": ${
          getErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to import file', {
        fileId: file.id,
        error: getErrorMessage(error),
      });
      tally.add({ status: 'failed' });
    }
  }

  if (droppedLinks > 0) {
    warnings.push(
      `${droppedLinks} file link(s) pointed at entities that are not present on this instance and were dropped.`
    );
  }

  moduleLogger.debug('File library import complete', {
    imported: tally.written,
    skipped: tally.skipped,
    failed: tally.failed,
    droppedLinks,
  });

  return { files: tally.written, skipped: tally.skipped + tally.failed };
}
