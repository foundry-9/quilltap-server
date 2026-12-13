/**
 * The folder a re-filed picture was filed under before it was re-filed.
 *
 * Readers that tell a story background or an avatar repaint by its folder
 * (`isStoryBackgroundFile`, `isAvatarFile`, `lib/photos/generated-image-kind.ts`)
 * read the link's folder since refactor 4.17 Phase 8: a writer files a
 * backdrop under `story-backgrounds/` and a repaint under `images/history/`,
 * and the link keeps that. Three paths re-file a project-less file into
 * Quilltap Uploads under a folder of their own, so its link's folder no longer
 * says what it was: the start-up filing of disk-keyed rows and the stray-file
 * tool (`recovered/`), restore's replay (`restored/`) and the `.qtap` import
 * (`imported/`). The `/story-backgrounds/` or `/character-avatars/` folder
 * such a file was filed under survives only on its `files` row, and the link
 * meta has no folder.
 *
 * So for a link under one of those folders, and only there, the folder is
 * read from the row behind the link (its recorded link or its alias,
 * `findFileRowsForIds`), else from the link's own path below the re-filed
 * folder: from refactor 4.17 Phase 8 part 2 the `.qtap` import files a
 * project-less file under `imported/<folder>/` and writes no row, so
 * `imported/story-backgrounds/x.webp` was filed under `/story-backgrounds/`.
 * Phase 11, which drops the `files` table, must carry the rows' folders
 * before it goes.
 *
 * Server-only.
 *
 * @module files/refiled-folder
 */

import path from 'path'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { normalizeFolderPath } from '@/lib/files/folder-utils'
import { findFileRowsForIds } from '@/lib/files/stored-file-ref'
import type { RepositoryContainer } from '@/lib/repositories/factory'

const LOG_CONTEXT = 'files.refiled-folder'

/** The Uploads folders a re-filing path writes under. */
const REFILED_FOLDERS = /^(recovered|restored|imported)\//i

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
 * The folder each link in `links` was filed under: the folder its row
 * recorded when the link was re-filed (above) and the row recorded one, else
 * the folder its path records below the re-filed folder, else the link's own
 * folder. Never throws: a failed row read leaves the links'
 * own folders (logged).
 */
export async function filedFolderPaths(
  links: ReadonlyArray<{ id: string; relativePath: string }>,
  repos: Pick<RepositoryContainer, 'files' | 'docMountLinkAliases'>,
): Promise<Map<string, string>> {
  const out = new Map(links.map((link) => [link.id, folderBelowRefiled(link.relativePath) ?? folderPathOfLink(link.relativePath)]))
  const refiled = links.filter((link) => REFILED_FOLDERS.test(link.relativePath)).map((link) => link.id)
  if (refiled.length === 0) return out
  try {
    let recorded = 0
    for (const [linkId, row] of await findFileRowsForIds(refiled, repos)) {
      if (row.folderPath && row.folderPath !== '/') {
        out.set(linkId, normalizeFolderPath(row.folderPath))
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
    logger.warn('Could not read the folders re-filed links were filed under; using their own', {
      context: LOG_CONTEXT,
      refiled: refiled.length,
      error: getErrorMessage(error),
    })
  }
  return out
}
