/**
 * Projects API v1 - File Association Actions
 *
 * GET /api/v1/projects/[id]?action=list-files - List project files
 * POST /api/v1/projects/[id]?action=add-file - Associate file with project
 * DELETE /api/v1/projects/[id]?action=remove-file - Remove file from project
 */

import { findFileRowForId, linkIdsForFileRows } from '@/lib/files/stored-file-ref';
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
import { requireLinkIdField } from '@/lib/api/stored-file-field';
import type { RequestContext } from '@/lib/api/middleware';
import { toError } from '@/lib/error-utils';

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
    const projectRows = allFiles.filter(f => f.projectId === projectId);
    // Each file by its link id (recorded, or through its row's alias), the id
    // `add-file` / `remove-file` take; a row no link holds keeps its own id.
    const linkIds = await linkIdsForFileRows(projectRows, repos);
    logger.debug('Listing project files from rows', { projectId, count: projectRows.length, linked: linkIds.size });
    const files = projectRows
      .map(f => ({
        id: linkIds.get(f.id) ?? f.id,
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
    logger.error('[Projects v1] Error listing project files', { projectId }, toError(error));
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
  const { linkId } = addFileSchema.parse(body);

  // The file is named by its link id (refactor 4.17 Phase 5); its row is the
  // one that records that link, or whose alias names it.
  const check = await requireLinkIdField(linkId, 'linkId', repos);
  if (!check.ok) return check.response;
  const file = await findFileRowForId(linkId, repos);
  if (!file) {
    return notFound('File');
  }

  // Associate file with project
  await repos.files.update(file.id, { projectId });

  logger.info('[Projects v1] File added to project', { projectId, linkId, fileRowId: file.id });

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
  const { linkId } = removeFileSchema.parse(body);

  // Remove projectId from the row that records the link (or whose alias names it) (refactor 4.17 Phase 5:
  // the file is named by its link id).
  const check = await requireLinkIdField(linkId, 'linkId', repos);
  if (!check.ok) return check.response;
  const file = await findFileRowForId(linkId, repos);
  if (file) {
    await repos.files.update(file.id, { projectId: null });
  }

  logger.info('[Projects v1] File removed from project', { projectId, linkId, fileRowId: file?.id ?? null });

  return successResponse({ success: true });
}
