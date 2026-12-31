/**
 * Project Document Store Bridge
 *
 * A project's uploads go into the project's own database-backed document
 * store as blobs (`store-blob.ts`), and the `files` row records the
 * `mount-blob:` key that write returns. This module is the project half: which
 * store is the project's, and where in it a file goes.
 *
 * Which store is the project's is `resolveProjectStore`
 * (`lib/mount-index/reach.ts`), the same answer the doc tools' `project` scope
 * gets, so an upload and a `doc_write_file` land in one store (#425). A blob
 * needs a database-backed store: when the project's official store is
 * folder-backed, frozen or missing the upload is refused with an error that
 * names it, never sent to a sibling store. Only a project that names no
 * official store (one the startup heal has not reached) still has its store
 * picked among its links.
 *
 * @module file-storage/project-store-bridge
 */

import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { pickPrimaryProjectStore } from '@/lib/mount-index/project-store-naming';
import { storeIsFrozen, storeMayBeRead } from '@/lib/mount-index/capabilities';
import { projectStoreRefusal, resolveProjectStore } from '@/lib/mount-index/reach';
import type { DocMountPoint, LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import {
  safeStoreFolder,
  sanitizeLeafName,
} from './bridge-path-helpers';
import { writeStoreBlob, type StoredBlob } from './store-blob';
import { linkMetaWriteOf } from './link-meta-write';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

interface ProjectStoreTarget {
  mountPointId: string;
  mountPointName: string;
}

/** Where a project's upload goes, or why it has nowhere to go. */
export type ProjectUploadTarget =
  | { ok: true; target: ProjectStoreTarget }
  | { ok: false; reason: string };

/**
 * Where a project's upload goes: the project's official store when it is
 * database-backed and not frozen, else a refusal that names the store. A project
 * that names no official store falls back to the heal heuristic over its
 * links (`pickPrimaryProjectStore`). Throws only when a lookup fails.
 */
export function resolveProjectUploadTarget(projectId: string): Promise<ProjectUploadTarget> {
  return resolveProjectTarget(projectId, 'write');
}

async function resolveProjectTarget(projectId: string, wantedFor: 'read' | 'write'): Promise<ProjectUploadTarget> {
  const repos = getRepositories();
  const projectStore = await resolveProjectStore(projectId, { for: wantedFor, context: 'project-store-bridge' }, repos);

  if (projectStore.store) {
    const store = projectStore.store;
    if (store.mountType !== 'database' || (store.storeType ?? 'documents') !== 'documents') {
      logger.warn('Project upload refused: the project official store cannot hold uploads', {
        projectId,
        mountPointId: store.id,
        mountType: store.mountType,
        storeType: store.storeType,
      });
      return {
        ok: false,
        reason:
          store.mountType !== 'database'
            ? `The project's document store "${store.name}" is a folder on disk and cannot take uploads; add the file to that folder directly, or convert the store to a database-backed one in the Scriptorium`
            : `The project's document store "${store.name}" is not a documents store and cannot take uploads`,
      };
    }
    logger.debug('Project upload goes to the project official store', { projectId, mountPointId: store.id });
    return { ok: true, target: { mountPointId: store.id, mountPointName: store.name } };
  }

  const refusal = projectStoreRefusal(projectStore);
  if (refusal) {
    logger.warn('Project upload refused: the project official store cannot be used', {
      projectId,
      status: projectStore.status,
      mountPointId: projectStore.mountPointId,
    });
    return { ok: false, reason: refusal };
  }

  // The project names no official store: the heal heuristic over its links.
  const links = await repos.projectDocMountLinks.findByProjectId(projectId);
  const mountPoints: DocMountPoint[] = [];
  for (const link of links) {
    const mp = await repos.docMountPoints.findById(link.mountPointId);
    if (mp && (wantedFor === 'read' ? storeMayBeRead(mp) : !storeIsFrozen(mp))) mountPoints.push(mp);
  }
  const chosen = pickPrimaryProjectStore(mountPoints);
  if (!chosen) {
    logger.debug('Project has no official store and no linked database-backed store', { projectId });
    return { ok: false, reason: `Project ${projectId} has no linked database-backed document store` };
  }
  logger.debug('Project names no official store; upload goes to the store picked among its links', {
    projectId,
    mountPointId: chosen.id,
  });
  return { ok: true, target: { mountPointId: chosen.id, mountPointName: chosen.name } };
}

/**
 * The project's own database-backed document store, if it has one that can be
 * used: {@link resolveProjectUploadTarget}'s store, or null when the upload
 * would be refused.
 *
 * @throws when the project or one of its stores cannot be read: an upload that
 *   looks here for the file it replaces would be filed beside it
 */
export async function getProjectDocumentStore(
  projectId: string | null | undefined
): Promise<ProjectStoreTarget | null> {
  if (!projectId) return null;

  const resolved = await withStrictRepositoryFailures(() => resolveProjectUploadTarget(projectId));
  return resolved.ok ? resolved.target : null;
}

/**
 * The same store for a caller that only reads what is in it: a frozen one too,
 * which takes no upload and is where the project's files are all the same.
 *
 * @throws when the project or one of its stores cannot be read
 */
export async function getProjectDocumentStoreToRead(projectId: string): Promise<ProjectStoreTarget | null> {
  const resolved = await withStrictRepositoryFailures(() => resolveProjectTarget(projectId, 'read'));
  return resolved.ok ? resolved.target : null;
}

interface WriteProjectFileInput extends LinkMetaWrite {
  projectId: string;
  filename: string;
  content: Buffer;
  contentType: string;
  folderPath?: string;
  description?: string;
  /** What closed an imported file where it came from (`StoreFileInput.closedAs`); its link is made closed. */
  closedAs?: DocumentPolicy;
}

/**
 * Write a file into the project's linked database-backed mount point.
 *
 * Bitmap images are transcoded to WebP (matching the HTTP blob upload path);
 * other MIME types are stored as-is. The file is listed in the project's
 * store, and its text is indexed so the doc tools and search can read it. A
 * plain `.svg` becomes a document (`svgAsDocument`).
 *
 * Throws, naming the store, when the project's store cannot take the upload
 * ({@link resolveProjectUploadTarget}).
 */
export async function writeProjectFileToMountStore(
  input: WriteProjectFileInput
): Promise<StoredBlob> {
  const resolved = await resolveProjectUploadTarget(input.projectId);
  if (!resolved.ok) {
    throw new Error(resolved.reason);
  }
  const target = resolved.target;

  const safeName = sanitizeLeafName(input.filename);
  // The folder is a store path (`safeStoreFolder`: separators collapsed,
  // traversal refused, each name made safe as a leaf is).
  const folderDir = safeStoreFolder(input.folderPath);
  logger.debug('Writing a project file into its store', {
    projectId: input.projectId,
    mountPointId: target.mountPointId,
    folder: folderDir,
    fileName: safeName,
  });

  return writeStoreBlob({
    mountPointId: target.mountPointId,
    relativePath: folderDir ? `${folderDir}/${safeName}` : safeName,
    content: input.content,
    contentType: input.contentType,
    originalFileName: safeName,
    description: input.description,
    ...(input.closedAs ? { closedAs: input.closedAs } : {}),
    ...linkMetaWriteOf(input),
    collision: 'unique-suffix',
    indexText: true,
    svgAsDocument: true,
  });
}
