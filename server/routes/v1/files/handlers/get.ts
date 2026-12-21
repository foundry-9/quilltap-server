import { requestUrl } from '@/lib/api/request-url';
import type { RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { normalizeFolderPath } from '@/lib/files/folder-utils';
import { folderPathOfLink } from '@/lib/files/refiled-folder';
import { successResponse, serverError, type ApiResponse } from '@/lib/api/responses';
import { ARCHIVE_BUNDLE_FOLDER, serializeArchiveBundle, serializeStoredFile } from '../shared';
import { listExportableLibraryFiles, loadLibraryFileContext } from '@/lib/export/library-files';
import type { StoredFileEntry } from '@/lib/api/contract/responses/files';
import { listArchiveBundles } from '@/lib/characters/archive-bundles';
import { toError } from '@/lib/error-utils';

/**
 * The categories that are never a link's meta: archive bundles (listed from
 * their `bundle.json` sidecars) and backups (nothing has filed a backup since
 * backups became downloads and `data/backups/`, so `BACKUP` lists nothing; the
 * value is still accepted).
 */
const NON_LINK_CATEGORIES = ['ARCHIVE', 'BACKUP'] as const;

/**
 * `GET /api/v1/files`: the stored files, newest first (refactor 4.17 Phase 8
 * part 2). A stored file is a live link with meta (what Quilltap filed), in
 * any store, answered by its link id; an archive bundle is answered from its
 * `bundle.json` sidecar by its id (`characters.archiveFileId`; Phase 11, §5.7).
 * Filters: `category` (the meta's; `ARCHIVE` lists only the bundles, `BACKUP`
 * nothing); `projectId` (files in that project's own store; never a bundle);
 * `filter=general` (files in no project's own store, bundles included);
 * `folderPath` (the file's folder in its store; a bundle's is `/archives/`).
 */
export async function handleGet(
  request: Request,
  ctx: RequestContext
): Promise<ApiResponse> {
  try {
    const searchParams = requestUrl(request).searchParams;
    const projectId = searchParams.get('projectId');
    const folderPath = searchParams.get('folderPath');
    const filter = searchParams.get('filter');
    const category = searchParams.get('category');
    const normalizedFolder = folderPath ? normalizeFolderPath(folderPath) : null;

    const wantsLinks = !category || !(NON_LINK_CATEGORIES as readonly string[]).includes(category);
    const wantsArchives = (!category || category === 'ARCHIVE') && !projectId;

    const listed: Array<{ entry: StoredFileEntry; createdAt: string }> = [];

    if (wantsLinks) {
      const entries = (await listExportableLibraryFiles(ctx.repos))
        .filter(({ meta }) => !category || meta.category === category);
      const context = await loadLibraryFileContext(entries, ctx.repos);
      for (const { link, meta } of entries) {
        const owner = context.projectByStore.get(link.mountPointId) ?? null;
        if (filter === 'general' ? owner !== null : projectId ? owner !== projectId : false) continue;
        const folder = folderPathOfLink(link.relativePath);
        if (normalizedFolder && folder !== normalizedFolder) continue;
        const description = link.description?.trim() ? link.description : null;
        listed.push({
          entry: serializeStoredFile({ linkId: link.id, link, meta }, { projectId: owner, folderPath: folder, description }),
          createdAt: link.createdAt,
        });
      }
    }

    if (wantsArchives && (!normalizedFolder || normalizedFolder === ARCHIVE_BUNDLE_FOLDER)) {
      const bundles = await listArchiveBundles();
      for (const bundle of bundles) {
        listed.push({ entry: serializeArchiveBundle(bundle), createdAt: bundle.createdAt });
      }
      logger.debug('[Files v1] Listed archive bundles', { count: bundles.length });
    }

    listed.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    logger.debug('[Files v1] Listed stored files', {
      count: listed.length,
      category,
      projectId,
      filter,
      folderPath: normalizedFolder,
    });
    return successResponse({
      files: listed.map(({ entry }) => entry),
    });
  } catch (error) {
    logger.error('[Files v1] Error listing files', {}, toError(error));
    return serverError('Failed to list files');
  }
}
