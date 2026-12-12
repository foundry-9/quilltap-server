import { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { normalizeFolderPath, resolveEffectiveFolderPath } from '@/lib/files/folder-utils';
import { successResponse, serverError } from '@/lib/api/responses';
import { serializeFileEntry } from '../shared';
import { linkIdsForFileRows } from '@/lib/files/stored-file-ref';
import { toError } from '@/lib/error-utils';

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

    const allFiles = await ctx.repos.files.findAll();
    let files = allFiles;

    if (category) {
      files = files.filter(file => file.category === category);
    }

    if (filter === 'general') {
      files = files.filter(file => file.projectId === null || file.projectId === undefined);
    } else if (projectId) {
      files = files.filter(file => file.projectId === projectId);
    }

    if (folderPath) {
      const normalizedPath = normalizeFolderPath(folderPath);
      files = files.filter(
        file => resolveEffectiveFolderPath(file.folderPath, file.storageKey) === normalizedPath
      );
    }

    files.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // Rows written before 4.17 record no link: answer each by its alias's link.
    const linkIds = await linkIdsForFileRows(files, ctx.repos);
    logger.debug('[Files v1] Listed files', { count: files.length, linked: linkIds.size });
    return successResponse({
      files: files.map((file) => serializeFileEntry(file, linkIds.get(file.id))),
    });
  } catch (error) {
    logger.error('[Files v1] Error listing files', {}, toError(error));
    return serverError('Failed to list files');
  }
}