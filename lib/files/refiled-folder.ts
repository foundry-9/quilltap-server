/**
 * The folder a re-filed picture was filed under before it was re-filed.
 *
 * Readers that tell a story background or an avatar repaint by its folder
 * (`isStoryBackgroundFile`, `isAvatarFile`, `lib/photos/generated-image-kind.ts`)
 * read the link's folder since refactor 4.17 Phase 8: a writer files a
 * backdrop under `story-backgrounds/` and a repaint under `images/history/`,
 * and the link keeps that. Three paths re-file a project-less file into
 * Quilltap Uploads under a folder of their own, so its link's folder no longer
 * says what it was: the start-up filing of pre-4.17 loose files (`recovered/`),
 * restore's replay of a pre-4.18 backup's rows (`restored/`) and the `.qtap`
 * import (`imported/`).
 *
 * So for a link under one of those folders, and only there, the folder is
 * the meta's `refiledFromFolder` (written by the re-filing path; for a file
 * re-filed before refactor 4.17 Phase 11, moved there from its retired
 * `files` row by `move-file-row-facts-onto-links-v1`), else the folder its
 * path records below the re-filed folder (the `.qtap` import files a
 * project-less file under `imported/<folder>/`, so
 * `imported/story-backgrounds/x.webp` was filed under `/story-backgrounds/`),
 * else the link's own folder.
 *
 * Server-only.
 *
 * @module files/refiled-folder
 */

import path from 'path'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { normalizeFolderPath } from '@/lib/files/folder-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'

const LOG_CONTEXT = 'files.refiled-folder'

/** The Uploads folders a re-filing path writes under. */
const REFILED_FOLDERS = /^(recovered|restored|imported)\//i

/** True when a link's path is under a folder a re-filing path writes under. Pure. */
export function isRefiledPath(relativePath: string): boolean {
  return REFILED_FOLDERS.test(relativePath)
}

/**
 * The folder a link's path records below its re-filed folder
 * (`imported/story-backgrounds/x.webp` → `/story-backgrounds/`), or null for
 * a file directly in it. Pure.
 */
export function folderBelowRefiled(relativePath: string): string | null {
  const below = relativePath.replace(REFILED_FOLDERS, '')
  if (below === relativePath) return null
  const folder = folderPathOfLink(below)
  return folder === '/' ? null : folder
}

/** A store path's folder in the `/folder/` form a `files` row's `folderPath` took (`/` at the root). */
export function folderPathOfLink(relativePath: string): string {
  const dir = path.posix.dirname(relativePath)
  return normalizeFolderPath(dir === '.' ? '/' : dir)
}

/**
 * The folder each link in `links` was filed under: for a re-filed link (above)
 * its meta's `refiledFromFolder` when it records one, else the folder its path
 * records below the re-filed folder; for any other link its own folder. A failed
 * meta read leaves the links' own folders (logged), or with `strict` is thrown:
 * for a caller that deletes by the folder.
 */
export async function filedFolderPaths(
  links: ReadonlyArray<{ id: string; relativePath: string }>,
  repos: Pick<RepositoryContainer, 'docMountLinkMeta'>,
  { strict = false }: { strict?: boolean } = {},
): Promise<Map<string, string>> {
  const out = new Map(links.map((link) => [link.id, folderBelowRefiled(link.relativePath) ?? folderPathOfLink(link.relativePath)]))
  const refiled = links.filter((link) => isRefiledPath(link.relativePath)).map((link) => link.id)
  if (refiled.length === 0) return out
  try {
    let recorded = 0
    const metas = strict ? await repos.docMountLinkMeta.findByLinkIdsOrThrow(refiled) : await repos.docMountLinkMeta.findByLinkIds(refiled)
    for (const [linkId, meta] of metas) {
      const folder = meta.refiledFromFolder ? normalizeFolderPath(meta.refiledFromFolder) : null
      if (folder && folder !== '/') {
        out.set(linkId, folder)
        recorded++
      }
    }
    logger.debug('Read the folders re-filed links were filed under', {
      context: LOG_CONTEXT,
      links: links.length,
      refiled: refiled.length,
      recorded,
    })
  } catch (error) {
    if (strict) throw error
    logger.warn('Could not read the folders re-filed links were filed under; using their own', {
      context: LOG_CONTEXT,
      refiled: refiled.length,
      error: getErrorMessage(error),
    })
  }
  return out
}
