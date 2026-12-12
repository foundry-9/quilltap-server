/**
 * The files filed under a project: how many, and when the newest one changed.
 *
 * Before refactor 4.17 Phase 8 a project's files were the `files` rows with
 * its `projectId`. From Phase 8 a file Quilltap filed for a project is also a
 * link with meta (`doc_mount_link_meta`) in the project's own store. Neither
 * alone is the whole answer while both exist:
 *
 * - the rows are the only record of files filed for a project whose store is
 *   folder-backed (a folder store's links are indexed from disk and carry no
 *   meta) or was converted after the files were filed;
 * - the meta covers files that reached the store without the row's
 *   `projectId` (a Library move), and every file once writers stop writing
 *   rows (Phase 8 part 2).
 *
 * So a project's files are the union, one file once: each row with its
 * `projectId` (identified by its link while one holds it, else by its own id)
 * and each link with meta in the project's own store, whether or not that
 * store is enabled (`resolveProjectStore` with `requireEnabled: false`, else
 * the store an upload would go to, `getProjectDocumentStore`). Home data
 * (last file activity) and project info (file count) both read it here.
 *
 * Server-only.
 *
 * @module projects/project-file-stats
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { linkIdsForFileRows } from '@/lib/files/stored-file-ref'
import { resolveProjectStore } from '@/lib/mount-index/reach'
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge'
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
  'files' | 'docMountLinkMeta' | 'docMountFileLinks' | 'docMountLinkAliases' | 'characters' | 'projects' | 'groups' | 'docMountPoints'
>

/**
 * The project's own store, enabled or not and whatever backs it: its official
 * store, else the store an upload to it would go to. Null when it has none or
 * the lookup fails (logged; the rows still count). The `files` export asks it
 * too, to say which project a stored file was filed for.
 */
export async function projectOwnStoreId(
  projectId: string,
  repos: Pick<RepositoryContainer, 'characters' | 'projects' | 'groups' | 'docMountPoints'>,
): Promise<string | null> {
  try {
    const official = await resolveProjectStore(projectId, { requireEnabled: false, context: 'project-file-stats' }, repos)
    if (official.store) return official.store.id
    if (official.mountPointId) return official.mountPointId
    return (await getProjectDocumentStore(projectId))?.mountPointId ?? null
  } catch (error) {
    logger.warn('Could not resolve a project\'s own store; counting its rows only', {
      context: LOG_CONTEXT,
      projectId,
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Filed-file stats for each project in `projectIds` (each present in the
 * map, zero when it has none). One read of the rows, one of the meta, and one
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
  const rows = (await repos.files.findAll()).filter((row) => !!row.projectId && wanted.has(row.projectId))
  const linkByRow = await linkIdsForFileRows(rows, repos)
  for (const row of rows) note(row.projectId!, linkByRow.get(row.id) ?? row.id, row.updatedAt)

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
    rows: rows.length,
    stores: projectsByStore.size,
    filedInStores: filed.length,
  })
  return out
}
