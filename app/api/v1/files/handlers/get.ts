import { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { normalizeFolderPath, resolveEffectiveFolderPath } from '@/lib/files/folder-utils';
import { folderPathOfLink } from '@/lib/files/refiled-folder';
import { successResponse, serverError } from '@/lib/api/responses';
import { serializeFileEntry, serializeStoredFile } from '../shared';
import { listExportableLibraryFiles, loadLibraryFileContext } from '@/lib/export/library-files';
import type { StoredFileEntry } from '@/lib/api/contract/responses/files';
import type { FileEntry } from '@/lib/schemas/file.types';
import { toError } from '@/lib/error-utils';

/** The categories whose files are `files` rows, never links: archive bundles and backups (until Phase 11). */
const ROW_CATEGORIES = ['ARCHIVE', 'BACKUP'] as const;

/**
 * `GET /api/v1/files`: the stored files, newest first (refactor 4.17 Phase 8
 * part 2). A stored file is a live link with meta (what Quilltap filed: what
 * a `files` row recorded before), in any store, answered by its link id; an
 * archive bundle or backup is its `files` row, as before. Filters: `category`
 * (the meta's, or the row's for `ARCHIVE` / `BACKUP`); `projectId` (files in
 * that project's own store); `filter=general` (files in no project's own
 * store); `folderPath` (the file's folder in its store).
 */
export async function handleGet(
  request: NextRequest,
  ctx: RequestContext
): Promise<NextResponse> {
  try {
    const searchParams = request.nextUrl.searchParams;
    const projectId = searchParams.get('projectId');
    const folderPath = searchParams.get('folderPath');
    const filter = searchParams.get('filter');
    const category = searchParams.get('category');
    const normalizedFolder = folderPath ? normalizeFolderPath(folderPath) : null;

    const wantsRows = !category || (ROW_CATEGORIES as readonly string[]).includes(category);
    const wantsLinks = !category || !(ROW_CATEGORIES as readonly string[]).includes(category);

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
        const description = link.description?.trim() ? link.description : context.rowDescriptions.get(link.id) ?? null;
        listed.push({
          entry: serializeStoredFile({ linkId: link.id, link, meta }, { projectId: owner, folderPath: folder, description }),
          createdAt: link.createdAt,
        });
      }
    }

    if (wantsRows) {
      const rows: FileEntry[] = [];
      for (const rowCategory of ROW_CATEGORIES) {
        if (category && category !== rowCategory) continue;
        rows.push(...await ctx.repos.files.findByCategory(rowCategory));
      }
      for (const row of rows) {
        if (filter === 'general' ? !!row.projectId : projectId ? row.projectId !== projectId : false) continue;
        if (normalizedFolder && resolveEffectiveFolderPath(row.folderPath, row.storageKey) !== normalizedFolder) continue;
        listed.push({ entry: serializeFileEntry(row), createdAt: row.createdAt });
      }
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
