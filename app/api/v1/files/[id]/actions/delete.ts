import { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { logger } from '@/lib/logger';
import { getFileAssociations } from '@/lib/files/get-file-associations';
import { getRepositories } from '@/lib/repositories/factory';
import { canGenerateThumbnail, cleanupThumbnails } from '@/lib/files/thumbnail-utils';
import { badRequest, notFound, serverError, successResponse } from '@/lib/api/responses';
import type { FileDeletedResponse } from '@/lib/api/contract/responses/files';
import { dissociateFileFromAll } from '../shared';
import { findFileRowForId, linkIdForFileRow } from '@/lib/files/stored-file-ref';
import { getErrorMessage, toError } from '@/lib/error-utils';

export async function handleDeleteFile(
  request: NextRequest,
  ctx: RequestContext,
  fileId: string
): Promise<NextResponse> {
  try {
    // The row describing the file: by its own id, by the link id a
    // reference holds from 4.17, or (a row written before then, which records
    // no link) through that link's alias (#599). From here on the row's id is
    // what is used.
    const fileEntry = await findFileRowForId(fileId, ctx.repos);
    if (!fileEntry) {
      return notFound('File');
    }
    const requestedId = fileId;
    fileId = fileEntry.id;
    logger.debug('[Files v1] Delete resolved its file row', { requestedId, fileId, mountLinkId: fileEntry.mountLinkId ?? null });

    const force = request.nextUrl.searchParams.get('force') === 'true';
    const dissociate = request.nextUrl.searchParams.get('dissociate') === 'true';

    // A held archive bundle is the only copy of an archived character's pruned
    // material (character-archive spec §4.2a) — deleting it leaves a tombstone
    // that can never be rehydrated. Raw read: a broken vault must not let the
    // holder slip past the guard.
    if (fileEntry.category === 'ARCHIVE' && !force) {
      const holders = await getRepositories().characters.findAllRaw();
      const holder = holders.find((c) => c.archiveFileId === fileId);
      if (holder) {
        return badRequest(
          `This bundle holds the only copy of ${holder.name}'s archived effects. Rehydrate them first, or pass force=true to discard the bundle regardless.`,
          { code: 'ARCHIVE_BUNDLE_HELD', characterId: holder.id }
        );
      }
    }

    // What the file is filed for: its link's subjects (refactor 4.17 spec
    // §5.8). A row no link holds (an archive bundle, a row whose bytes are
    // gone) has only its own `linkedTo`.
    const linkId = await linkIdForFileRow(fileEntry, ctx.repos);
    const subjects: string[] = linkId
      ? (await ctx.repos.docMountLinkMeta.findSubjectsByLinkIds([linkId])).get(linkId) ?? []
      : fileEntry.linkedTo;
    logger.debug('[Files v1] Delete read the file subjects', {
      fileId,
      linkId,
      subjectCount: subjects.length,
      subjectsFrom: linkId ? 'link' : 'row',
    });

    if (dissociate && subjects.length > 0) {
      await dissociateFileFromAll(fileId, fileEntry, ctx.repos, linkId);

      const updatedFile = await ctx.repos.files.findById(fileId);
      if (updatedFile) {
        Object.assign(fileEntry, updatedFile);
      }
    }

    if (!force && !dissociate && subjects.length > 0) {
      const refIds = Array.from(new Set([
        fileId,
        requestedId,
        ...(fileEntry.mountLinkId ? [fileEntry.mountLinkId] : []),
        ...(linkId ? [linkId] : []),
      ]));
      const associations = await getFileAssociations(
        refIds,
        ctx.repos,
        linkId ? {} : { subjects: fileEntry.linkedTo },
      );
      const hasRealAssociations =
        associations.characters.length > 0 || associations.messages.length > 0;

      if (hasRealAssociations) {
        return badRequest('File is linked to other items', {
          code: 'FILE_HAS_ASSOCIATIONS',
          associations,
        });
      }

      logger.info('[Files v1] File has stale subjects, cleaning up before deletion', {
        fileId,
        linkId,
        staleSubjectCount: subjects.length,
      });
      if (linkId) {
        await ctx.repos.docMountFileLinks.removeSubjects(linkId);
      }
      await ctx.repos.files.update(fileId, { linkedTo: [] });
    }

    if (fileEntry.storageKey) {
      try {
        await fileStorageManager.deleteFile(fileEntry);
      } catch (storageError) {
        logger.warn('[Files v1] Failed to delete file from storage', {
          fileId,
          storageKey: fileEntry.storageKey,
          error: getErrorMessage(storageError),
        });
      }
    }

    if (canGenerateThumbnail(fileEntry.mimeType)) {
      cleanupThumbnails(fileEntry.id, fileEntry.mountLinkId, requestedId).catch((error) => {
        logger.warn('[Files v1] Failed to clean up thumbnails', {
          fileId,
          error: getErrorMessage(error),
        });
      });
    }

    const deleted = await ctx.repos.files.delete(fileId);
    if (!deleted) {
      logger.warn('[Files v1] File metadata not found when attempting deletion', { fileId });
      return notFound('File');
    }

    logger.info('[Files v1] File deleted successfully', {
      fileId,
      hadStorageKey: !!fileEntry.storageKey,
    });

    return successResponse<FileDeletedResponse>({ success: true });
  } catch (error) {
    logger.error('[Files v1] Error deleting file', { fileId }, toError(error));
    return serverError('Failed to delete file');
  }
}