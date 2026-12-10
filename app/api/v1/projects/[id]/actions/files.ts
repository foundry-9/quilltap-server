/**
 * Projects API v1 - File Association Actions
 *
 * GET /api/v1/projects/[id]?action=list-files - List project files
 * POST /api/v1/projects/[id]?action=add-file - Associate file with project
 * DELETE /api/v1/projects/[id]?action=remove-file - Remove file from project
 */

import { NextRequest, NextResponse } from 'next/server';
import { exists } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { notFound, serverError, successResponse } from '@/lib/api/responses';
import { resolveEffectiveFolderPath } from '@/lib/files/folder-utils';
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge';
import { resolveProjectStore } from '@/lib/mount-index/reach';
import { detectMimeType } from '@/lib/file-storage/scanner';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { addFileSchema, removeFileSchema } from '@/lib/api/contract/schemas/projects';
import type { RequestContext } from '@/lib/api/middleware';

/**
 * Map a doc_mount_files row's fileType (+ filename, for the 'blob' catch-all)
 * to a concrete MIME type for the Files card thumbnail and preview.
 */
function mimeForMountFile(file: DocMountFileLinkWithContent): string {
  switch (file.fileType) {
    case 'pdf': return 'application/pdf';
    case 'docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'markdown': return 'text/markdown';
    case 'txt': return 'text/plain';
    case 'json': return 'application/json';
    case 'jsonl': return 'application/jsonl';
    case 'blob': return detectMimeType(file.fileName);
  }
}

/**
 * List files associated with project
 */
export async function handleListFiles(
  projectId: string,
  { repos }: RequestContext
): Promise<NextResponse> {
  try {
    const project = await repos.projects.findById(projectId);
    if (!exists(project)) {
      return notFound('Project');
    }

    // When the project has a linked primary Scriptorium store, the store is
    // the source of truth — its doc_mount_files rows reflect what's actually
    // in the Browse All Files modal, so the Files card count tracks reality
    // rather than the legacy files-table (which keeps pre-migration rows
    // with stale on-disk storageKeys after Stage 1 archives the directory).
    // The store the project names is listed whatever backs it; a project that
    // names none falls to the store an upload would go to.
    const official = await resolveProjectStore(projectId, { requireEnabled: false, context: 'project-files-list' });
    const primaryStore = official.store
      ? { mountPointId: official.store.id, mountPointName: official.store.name }
      : await getProjectDocumentStore(projectId);
    logger.debug('Listing project files', {
      projectId,
      officialStoreStatus: official.status,
      mountPointId: primaryStore?.mountPointId ?? null,
    });
    if (primaryStore) {
      const mountFiles = await repos.docMountFiles.findByMountPointId(primaryStore.mountPointId);
      const files = mountFiles.map(f => {
        const mimeType = mimeForMountFile(f);
        return {
          id: f.id,
          originalFilename: f.fileName,
          filename: f.fileName,
          mimeType,
          size: f.fileSizeBytes,
          category: mimeType.startsWith('image/') ? 'IMAGE' : 'DOCUMENT',
          description: null,
          projectId,
          folderPath: null,
          width: null,
          height: null,
          createdAt: f.createdAt,
          updatedAt: f.lastModified || f.updatedAt,
          mountPointId: f.mountPointId,
          relativePath: f.relativePath,
        };
      });

      return successResponse({
        files,
        count: files.length,
      });
    }

    const allFiles = await repos.files.findAll();
    const files = allFiles
      .filter(f => f.projectId === projectId)
      .map(f => ({
        id: f.id,
        originalFilename: f.originalFilename,
        filename: f.originalFilename,
        mimeType: f.mimeType,
        size: f.size,
        category: f.category,
        description: f.description,
        projectId: f.projectId,
        folderPath: resolveEffectiveFolderPath(f.folderPath, f.storageKey),
        width: f.width,
        height: f.height,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
      }));

    return successResponse({
      files,
      count: files.length,
    });
  } catch (error) {
    logger.error('[Projects v1] Error listing project files', { projectId }, error instanceof Error ? error : undefined);
    return serverError('Failed to list files');
  }
}

/**
 * Associate file with project
 */
export async function handleAddFile(
  req: NextRequest,
  projectId: string,
  { repos }: RequestContext
): Promise<NextResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }

  const body = await req.json();
  const { fileId } = addFileSchema.parse(body);

  // Check the file exists: a link id (what uploads answer with from 4.17) or
  // a `files.id` finds its row.
  const file = await repos.files.findByIdOrMountLinkId(fileId);
  if (!file) {
    return notFound('File');
  }

  // Associate file with project
  await repos.files.update(file.id, { projectId });

  logger.info('[Projects v1] File added to project', { projectId, fileId, fileRowId: file.id });

  return successResponse({ success: true });
}

/**
 * Remove file from project
 */
export async function handleRemoveFile(
  req: NextRequest,
  projectId: string,
  { repos }: RequestContext
): Promise<NextResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }

  const body = await req.json();
  const { fileId } = removeFileSchema.parse(body);

  // Remove projectId from the file's row (found by its id or the link id a
  // reference holds from 4.17).
  const file = await repos.files.findByIdOrMountLinkId(fileId);
  if (file) {
    await repos.files.update(file.id, { projectId: null });
  }

  logger.info('[Projects v1] File removed from project', { projectId, fileId, fileRowId: file?.id ?? null });

  return successResponse({ success: true });
}
