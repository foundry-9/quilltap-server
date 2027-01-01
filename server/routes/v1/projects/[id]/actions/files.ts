/**
 * Projects API v1 - File Association Actions
 *
 * GET /api/v1/projects/[id]?action=list-files - List project files
 * POST /api/v1/projects/[id]?action=add-file - Move a file into the project's store
 * DELETE /api/v1/projects/[id]?action=remove-file - Move a file out to Quilltap Uploads, and unfile it from the project
 */

import { guardLinkStore } from '@/lib/files/link-store-guard';
import { findStoredFilesBySubject, storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import { folderPathOfLink } from '@/lib/files/refiled-folder';
import { exists } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { badRequest, errorResponse, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { getProjectDocumentStoreToRead } from '@/lib/file-storage/project-store-bridge';
import { classifyMountOrThrow, projectStoreRefusal, resolveProjectStore } from '@/lib/mount-index/reach';
import { getUserUploadsStore, requireUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';
import { moveFile, FileOpError } from '@/lib/mount-index/file-ops';
import { DatabaseStoreError } from '@/lib/mount-index/database-store';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { detectMimeType } from '@/lib/file-storage/scanner';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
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
): Promise<ApiResponse> {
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
    const official = await resolveProjectStore(projectId, { for: 'row', context: 'project-files-list' });
    const primaryStore = official.store
      ? { mountPointId: official.store.id, mountPointName: official.store.name }
      : await getProjectDocumentStoreToRead(projectId);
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

    // No store of its own: the files filed for the project by subject (what
    // an older `files` row's `projectId` named; refactor 4.17 Phase 11 moved
    // it onto the link), each by its link id, the id `add-file` /
    // `remove-file` take.
    const filed = await findStoredFilesBySubject(projectId, repos);
    logger.debug('Listing project files filed for it by subject', { projectId, count: filed.length });
    const files = filed.map(({ linkId, link, meta }) => {
      const mimeType = storedMimeTypeOf(link);
      return {
        id: linkId,
        originalFilename: storedFileNameOf(link),
        filename: storedFileNameOf(link),
        mimeType,
        size: link.fileSizeBytes,
        category: meta?.category ?? (mimeType.startsWith('image/') ? 'IMAGE' : 'DOCUMENT'),
        description: link.description || null,
        projectId,
        folderPath: folderPathOfLink(link.relativePath),
        width: meta?.width ?? null,
        height: meta?.height ?? null,
        createdAt: link.createdAt,
        updatedAt: link.updatedAt,
      };
    });

    return successResponse({
      files,
      count: files.length,
    });
  } catch (error) {
    logger.error('[Projects v1] Error listing project files', { projectId }, toError(error));
    return serverError('Failed to list files');
  }
}

/** The project's own store, as `list-files` resolves it, or why there is none. */
type ProjectOwnStore =
  | { ok: true; mountPointId: string; mountPointName: string }
  | { ok: false; reason: string };

/**
 * The store `list-files` lists: the store the project names, whatever backs
 * it, else the store an upload would go to. `add-file` moves a file into it
 * and `remove-file` out of it, so what they move is what the Files card shows.
 */
async function findProjectOwnStore(projectId: string, context: string): Promise<ProjectOwnStore> {
  const official = await resolveProjectStore(projectId, { for: 'row', context });
  if (official.store) {
    return { ok: true, mountPointId: official.store.id, mountPointName: official.store.name };
  }
  const fallback = await getProjectDocumentStoreToRead(projectId);
  if (fallback) return { ok: true, ...fallback };
  logger.debug('[Projects v1] Project has no store of its own', { projectId, status: official.status, context });
  return {
    ok: false,
    reason: projectStoreRefusal(official) ?? 'The project has no document store of its own to hold its files',
  };
}

/** A store's row, for the checks a move into or out of a project needs. */
async function loadStore(repos: RequestContext['repos'], mountPointId: string): Promise<DocMountPoint | null> {
  return repos.docMountPoints.findById(mountPointId);
}

/**
 * Why a store's file may not be moved into a project, or null when it may:
 * only Quilltap Uploads and another project's own store give files up to a
 * project. Anything else (a character's vault, a group's store, Quilltap
 * General, Lantern Backgrounds, a store linked to no owner) belongs to
 * something that still uses the file. A store in a folder (Quilltap Uploads can
 * be in one) is passed on: `moveLinkBetweenStores` refuses it as a folder.
 */
async function refusalToTakeFrom(
  repos: RequestContext['repos'],
  sourceMountPointId: string,
  uploadsMountPointId: string | null,
): Promise<string | null> {
  if (sourceMountPointId === uploadsMountPointId) return null;
  const owner = await classifyMountOrThrow(sourceMountPointId);
  // A character that has the store too, archived or not, still uses the file.
  const character = owner?.holders.find((holder) => holder.kind === 'character');
  if (owner?.scope === 'project' && !character) return null;
  const moveAway = 'moving it into the project would pull it out from under its owner';
  if (character) return `The file is in ${character.name}'s character vault; ${moveAway}. Copy it into the project instead.`;
  switch (owner?.scope) {
    case 'group':
      return `The file is in the store of the group ${owner.ownerName}; ${moveAway}. Copy it into the project instead.`;
    case 'general':
      return `The file is in Quilltap General; ${moveAway}. Copy it into the project instead.`;
    default: {
      const store = await loadStore(repos, sourceMountPointId);
      if (store && store.mountType !== 'database') return null;
      const name = store?.name ?? sourceMountPointId;
      return `The file is in the store "${name}", which is neither Quilltap Uploads nor a project's own store; ${moveAway}. Copy it into the project instead.`;
    }
  }
}

/**
 * Move a link between two stores at the same relative path, through the
 * store browser's Move door (`moveFile`), which keeps the link id between two
 * database-backed stores. A folder-backed end is refused first: a file moved
 * into or out of a folder is indexed afresh under a new id, so the id the
 * caller holds would name nothing. Answers the HTTP refusal, or null when the
 * move was made.
 */
async function moveLinkBetweenStores(
  repos: RequestContext['repos'],
  link: { id: string; mountPointId: string; relativePath: string },
  destMountPointId: string,
  label: string,
): Promise<ApiResponse | null> {
  const [source, dest] = await Promise.all([
    loadStore(repos, link.mountPointId),
    loadStore(repos, destMountPointId),
  ]);
  for (const store of [source, dest]) {
    if (store && store.mountType !== 'database') {
      logger.info('[Projects v1] Refused a move through a folder-backed store', {
        linkId: link.id,
        mountPointId: store.id,
        mountType: store.mountType,
        label,
      });
      return badRequest(
        `The store "${store.name}" is a folder on disk; a file moved into or out of it would be indexed afresh under a new id. Move it in the Scriptorium instead.`,
      );
    }
  }
  try {
    const result = await moveFile({
      sourceMountPointId: link.mountPointId,
      sourcePath: link.relativePath,
      destMountPointId,
      destPath: link.relativePath,
    });
    logger.debug('[Projects v1] Moved a file between stores', {
      linkId: link.id,
      from: result.sourceMountPointId,
      to: result.destMountPointId,
      destPath: result.destPath,
      strategy: result.strategy,
      label,
    });
    return null;
  } catch (error) {
    const collision =
      (error instanceof FileOpError && error.code === 'DEST_EXISTS') ||
      (error instanceof DatabaseStoreError && error.code === 'CONFLICT');
    if (collision) {
      logger.info('[Projects v1] Move refused: the path is taken at the destination', {
        linkId: link.id,
        destMountPointId,
        path: link.relativePath,
        label,
      });
      return errorResponse(
        `A file already stands at ${link.relativePath} in the destination store; rename one of them first.`,
        409,
        { code: 'DEST_EXISTS', extra: { path: link.relativePath } },
      );
    }
    return fileOpFailure(error, label, { linkId: link.id, destMountPointId });
  }
}

/**
 * Add a file to the project: move its link into the project's own store at
 * the same relative path (refactor 4.17 Phase 8). A file already there is
 * left where it is.
 */
export async function handleAddFile(
  req: Request,
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }

  const body = await req.json();
  const { linkId } = addFileSchema.parse(body);

  // The file is named by its link id (refactor 4.17 Phase 5).
  const check = await requireLinkIdField(linkId, 'linkId', repos);
  if (!check.ok) return check.response;
  const link = check.link;

  const store = await findProjectOwnStore(projectId, 'project-add-file');
  if (!store.ok) return badRequest(store.reason);

  let moved = false;
  if (link.mountPointId === store.mountPointId) {
    logger.debug('[Projects v1] File is already in the project store', { projectId, linkId, mountPointId: store.mountPointId });
  } else {
    const uploads = await getUserUploadsStore();
    const refusal = await refusalToTakeFrom(repos, link.mountPointId, uploads?.mountPointId ?? null);
    if (refusal) {
      logger.info('[Projects v1] Refused to move a file into the project', { projectId, linkId, sourceMountPointId: link.mountPointId });
      return badRequest(refusal);
    }
    const failure = await moveLinkBetweenStores(repos, link, store.mountPointId, 'add file to project');
    if (failure) return failure;
    moved = true;
  }

  logger.info('[Projects v1] File added to project', {
    projectId,
    linkId,
    moved,
    fromMountPointId: link.mountPointId,
    toMountPointId: store.mountPointId,
  });

  return successResponse({ success: true });
}

/**
 * Remove a file from the project: move its link out of the project's own
 * store into Quilltap Uploads at the same relative path (refactor 4.17
 * Phase 8), and take the project off the link's subjects, so a file filed for
 * the project by subject (what an older `files` row's `projectId` named;
 * refactor 4.17 Phase 11) stops counting as the project's. A file outside the
 * project's store is left where it is: only its project subject goes.
 */
export async function handleRemoveFile(
  req: Request,
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }

  const body = await req.json();
  const { linkId } = removeFileSchema.parse(body);

  // The file is named by its link id (refactor 4.17 Phase 5).
  const check = await requireLinkIdField(linkId, 'linkId', repos);
  if (!check.ok) return check.response;
  const link = check.link;

  const store = await findProjectOwnStore(projectId, 'project-remove-file');
  const inProjectStore = store.ok && link.mountPointId === store.mountPointId;

  let moved = false;
  if (inProjectStore) {
    let uploads: { mountPointId: string };
    try {
      uploads = await requireUserUploadsStore();
    } catch (error) {
      const refused = storeRefusalResponse(error, 'remove file from project', { projectId, linkId });
      if (refused) return refused;
      logger.error('[Projects v1] Quilltap Uploads cannot take a file out of the project', { projectId, linkId }, toError(error));
      return serverError('Quilltap Uploads is not available to take the file');
    }
    const failure = await moveLinkBetweenStores(repos, link, uploads.mountPointId, 'remove file from project');
    if (failure) return failure;
    moved = true;
  } else {
    logger.debug('[Projects v1] File is not in the project store; nothing to move', {
      projectId,
      linkId,
      mountPointId: link.mountPointId,
      projectMountPointId: store.ok ? store.mountPointId : null,
    });
    await guardLinkStore(linkId, 'projects.removeFile', 'delete');
  }

  // Unfiled from the project wherever it now is.
  const subjectsRemoved = await repos.docMountFileLinks.removeSubjects(linkId, [projectId]);

  logger.info('[Projects v1] File removed from project', { projectId, linkId, moved, subjectsRemoved });

  return successResponse({ success: true });
}
