/**
 * The files filed under a project: how many, and when the newest one changed.
 *
 * A project's files are the union, one file once, of:
 *
 * - each link with meta (`doc_mount_link_meta`) in the project's own store,
 *   whether or not that store is enabled (`resolveProjectStore` with
 *   `requireEnabled: false`, else the store an upload would go to,
 *   `getProjectDocumentStore`): what Quilltap files for a project since
 *   refactor 4.17 Phase 8, and what reached the store by a Library move;
 * - each link whose subjects name the project (`doc_mount_link_subjects`):
 *   a file filed for the project before 4.18 whose link lives elsewhere (a
 *   folder-backed or converted store, Quilltap Uploads). Its retired `files`
 *   row's `projectId` was moved onto the link as that subject by
 *   `move-file-row-facts-onto-links-v1` (refactor 4.17 Phase 11), and a
 *   pre-4.18 backup's rows get it from restore's fold.
 *
 * Home data (last file activity), project info and the project list (file
 * count) all read it here, as the project chat upload's dedupe reads the same
 * two sets (`findProjectHoldings`).
 *
 * Server-only.
 *
 * @module projects/project-file-stats
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { findStoredFilesBySubjects } from '@/lib/files/stored-file-records'
import { resolveProjectStore } from '@/lib/mount-index/reach'
import { resolveProjectUploadTarget } from '@/lib/file-storage/project-store-bridge'
import type { RepositoryContainer } from '@/lib/repositories/factory'

const LOG_CONTEXT = 'projects.project-file-stats'

/** One project's filed files. */
export interface ProjectFileStats {
  count: number
  /** The newest `updatedAt` among them; null when there are none. */
  lastFileActivity: Date | null
}

type Repos = Pick<
  RepositoryContainer,
  'docMountLinkMeta' | 'docMountFileLinks' | 'characters' | 'projects' | 'groups' | 'docMountPoints'
>

type StoreRepos = Pick<RepositoryContainer, 'characters' | 'projects' | 'groups' | 'docMountPoints'>

/**
 * The project's own store, enabled or not and whatever backs it: its official
 * store, else the store an upload to it would go to. Null when it has none; a
 * lookup that fails throws. The `files` export asks it, to say which project a
 * stored file was filed for.
 */
export async function readProjectOwnStoreId(projectId: string, repos: StoreRepos): Promise<string | null> {
  const official = await resolveProjectStore(projectId, { requireEnabled: false, context: 'project-file-stats' }, repos)
  if (official.store) return official.store.id
  if (official.mountPointId) return official.mountPointId
  const upload = await resolveProjectUploadTarget(projectId)
  return upload.ok ? upload.target.mountPointId : null
}

/**
 * {@link readProjectOwnStoreId} for a count or a listing: null when the lookup
 * fails too (logged; the files filed for the project by subject still count).
 * A chat upload asks it as well, to look for the file it would repeat.
 */
export async function projectOwnStoreId(projectId: string, repos: StoreRepos): Promise<string | null> {
  try {
    return await readProjectOwnStoreId(projectId, repos)
  } catch (error) {
    logger.warn('Could not resolve a project\'s own store; counting the files filed for it by subject only', {
      context: LOG_CONTEXT,
      projectId,
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Filed-file stats for each project in `projectIds` (each present in the
 * map, zero when it has none). One subject read, one meta read, and one
 * store lookup per project.
 */
export async function findProjectFileStats(
  projectIds: readonly string[],
  repos: Repos,
): Promise<Map<string, ProjectFileStats>> {
  const wanted = new Set(projectIds.filter(Boolean))
  const files = new Map<string, Map<string, Date>>()
  for (const projectId of wanted) files.set(projectId, new Map())
  if (wanted.size === 0) return new Map()

  const note = (projectId: string, fileKey: string, updatedAt: string) => {
    const byFile = files.get(projectId)
    if (!byFile) return
    const at = new Date(updatedAt)
    const seen = byFile.get(fileKey)
    if (!seen || at > seen) byFile.set(fileKey, at)
  }

  // The rows filed under each project, each known by its link while one holds it.
  const bySubject = await findStoredFilesBySubjects(Array.from(wanted), repos)
  let filedBySubject = 0
  for (const [projectId, records] of bySubject) {
    for (const record of records) {
      note(projectId, record.link.id, record.meta?.updatedAt ?? record.link.updatedAt)
      filedBySubject++
    }
  }

  // The links with meta in each project's own store.
  const ids = Array.from(wanted)
  const storeIds = await Promise.all(ids.map((projectId) => projectOwnStoreId(projectId, repos)))
  const projectsByStore = new Map<string, string[]>()
  ids.forEach((projectId, i) => {
    const storeId = storeIds[i]
    if (!storeId) return
    const owners = projectsByStore.get(storeId)
    if (owners) owners.push(projectId)
    else projectsByStore.set(storeId, [projectId])
  })
  const filed = projectsByStore.size > 0
    ? await repos.docMountLinkMeta.findInMountPoints(Array.from(projectsByStore.keys()))
    : []
  for (const { mountPointId, meta } of filed) {
    for (const projectId of projectsByStore.get(mountPointId) ?? []) note(projectId, meta.linkId, meta.updatedAt)
  }

  const out = new Map<string, ProjectFileStats>()
  for (const [projectId, byFile] of files) {
    let last: Date | null = null
    for (const at of byFile.values()) if (!last || at > last) last = at
    out.set(projectId, { count: byFile.size, lastFileActivity: last })
  }
  logger.debug('Project file stats', {
    context: LOG_CONTEXT,
    projects: wanted.size,
    filedBySubject,
    stores: projectsByStore.size,
    filedInStores: filed.length,
  })
  return out
}
