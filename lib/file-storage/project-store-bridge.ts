/**
 * Project Document Store Bridge
 *
 * A project's uploads go into the project's own database-backed document
 * store as blobs (`store-blob.ts`), and the `files` row records the
 * `mount-blob:` key that write returns. This module is the project half: which
 * store is the project's, and where in it a file goes.
 *
 * Only database-backed mount points participate. Filesystem / obsidian stores
 * are ignored — those already manage their own disk layout and a redirect
 * would be a step sideways rather than forward.
 *
 * @module file-storage/project-store-bridge
 */

import { getRepositories } from '@/lib/repositories/factory';
import { pickPrimaryProjectStore } from '@/lib/mount-index/project-store-naming';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import {
  UNSAFE_LEAF_CHARS,
  sanitizeLeafName,
} from './bridge-path-helpers';
import { writeStoreBlob, type StoredBlob } from './store-blob';

interface ProjectStoreTarget {
  mountPointId: string;
  mountPointName: string;
}

/**
 * Look up the project's own database-backed document store, if any: the one
 * the project names (`officialMountPointId`) among its links, whatever that
 * store is called. Returns null when the project has no link, when the link
 * points at a filesystem / obsidian store, or when the mount index DB is
 * unavailable.
 */
export async function getProjectDocumentStore(
  projectId: string | null | undefined
): Promise<ProjectStoreTarget | null> {
  if (!projectId) return null;

  try {
    const repos = getRepositories();
    const links = await repos.projectDocMountLinks.findByProjectId(projectId);
    if (!links.length) return null;

    const mountPoints: DocMountPoint[] = [];
    for (const link of links) {
      const mp = await repos.docMountPoints.findById(link.mountPointId);
      if (mp) mountPoints.push(mp);
    }

    // The project names its own store; a rename of that store must not send
    // its files to whichever linked store happens to carry the old-style name.
    const project = await repos.projects.findByIdRaw(projectId);
    const chosen = pickPrimaryProjectStore(mountPoints, project?.officialMountPointId);
    if (!chosen) return null;
    return { mountPointId: chosen.id, mountPointName: chosen.name };
  } catch (error) {
    return null;
  }
}

interface WriteProjectFileInput {
  projectId: string;
  filename: string;
  content: Buffer;
  contentType: string;
  folderPath?: string;
  description?: string;
}

/**
 * Write a file into the project's linked database-backed mount point.
 *
 * Bitmap images are transcoded to WebP (matching the HTTP blob upload path);
 * other MIME types are stored as-is. The file is listed in the project's
 * store, and its text is indexed so the doc tools and search can read it.
 *
 * Throws if the project has no linked database-backed store — callers should
 * check getProjectDocumentStore() first when a disk fallback is desired.
 */
export async function writeProjectFileToMountStore(
  input: WriteProjectFileInput
): Promise<StoredBlob> {
  const target = await getProjectDocumentStore(input.projectId);
  if (!target) {
    throw new Error(
      `Project ${input.projectId} has no linked database-backed document store`
    );
  }

  const safeName = sanitizeLeafName(input.filename);
  const folderDir = normaliseFolderDir(input.folderPath);

  return writeStoreBlob({
    mountPointId: target.mountPointId,
    relativePath: folderDir ? `${folderDir}/${safeName}` : safeName,
    content: input.content,
    contentType: input.contentType,
    originalFileName: safeName,
    description: input.description,
    collision: 'unique-suffix',
    indexText: true,
  });
}

// ============================================================================
// Internal helpers
// ============================================================================

function normaliseFolderDir(folderPath?: string | null): string {
  if (!folderPath) return '';
  const trimmed = folderPath.replace(/^\/+|\/+$/g, '').replace(/\\+/g, '/');
  if (!trimmed) return '';
  const parts = trimmed
    .split('/')
    .map(seg => seg.replace(UNSAFE_LEAF_CHARS, '_'))
    .filter(seg => seg.length > 0);
  return parts.join('/');
}

