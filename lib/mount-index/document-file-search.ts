/**
 * Document file search — by name and path, for the composer's `#` menu.
 *
 * The operator types `#scen` and wants the documents whose file name or path
 * contains it, best match first. This is neither of its siblings:
 * `document-search.ts` ranks chunks by meaning and `document-text-search.ts`
 * scans names, paths *and* text for the global search bar, newest first. Here
 * only names and paths are matched, and the order is match strength — an exact
 * file name, a file-name prefix, a file-name substring, a path substring — with
 * the limit applied after the ordering (`searchFilesRanked`).
 *
 * Scope notes, the same as the search bar's:
 * - Every enabled store is searched, character vaults included — except the
 *   vaults of archived characters, which are tombstones.
 * - Documents flagged `character_read: false` ARE listed. The menu is the
 *   operator's; that flag gates characters, and it is enforced when a
 *   reference is delivered (`doc-references-section.ts`), not when it is typed.
 *
 * Each result carries the document's published `qtap://` address, which is
 * what the composer writes into the message.
 *
 * @module mount-index/document-file-search
 */

import { getRepositories } from '@/lib/repositories/factory'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { buildDocStoreUriResolver } from '@/lib/doc-edit/uri-producers'
import { getArchivedCharacterVaultMountPointIds } from './character-vault'

const logger = createServiceLogger('DocumentFileSearch')

/** Results returned when the caller names no limit. */
export const DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT = 20

/** The most results one call may ask for. */
export const DOCUMENT_FILE_SEARCH_MAX_LIMIT = 50

export interface DocumentFileSearchResult {
  mountPointId: string
  mountPointName: string
  /** The `doc_mount_files` row id — the content's identity. */
  fileId: string
  /** The `doc_mount_file_links` row id — this file at this path in this store. */
  linkId: string
  fileName: string
  relativePath: string
  /** The published `qtap://` address (the store's UUID when its name is ambiguous). */
  uri: string
}

export interface DocumentFileSearchOptions {
  /** Maximum results (default {@link DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT}, capped at the maximum). */
  limit?: number
  /** Search only these stores (still subject to the enabled and archived-vault rules). */
  mountPointIds?: string[]
}

/**
 * Find documents whose file name or path contains `query`, best match first.
 * An empty query finds nothing.
 */
export async function searchDocumentFiles(
  query: string,
  opts: DocumentFileSearchOptions = {}
): Promise<DocumentFileSearchResult[]> {
  const startedAt = Date.now()
  const trimmed = query.trim()
  if (trimmed.length === 0) return []

  const limit = Math.max(
    1,
    Math.min(opts.limit ?? DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT, DOCUMENT_FILE_SEARCH_MAX_LIMIT)
  )

  const repos = getRepositories()
  const enabled = await repos.docMountPoints.findEnabled()

  const excluded = new Set<string>()
  try {
    for (const id of await getArchivedCharacterVaultMountPointIds()) excluded.add(id)
  } catch (error) {
    // Fail CLOSED, as the search bar does: if the archived vaults cannot be
    // told apart, no character vault is offered. Ordinary stores still are.
    logger.error(
      'Could not resolve archived character vaults; leaving every character vault out of the document menu',
      { error: error instanceof Error ? error.message : String(error) }
    )
    for (const mp of enabled) {
      if (mp.storeType === 'character') excluded.add(mp.id)
    }
  }

  const wanted = opts.mountPointIds && opts.mountPointIds.length > 0 ? new Set(opts.mountPointIds) : null
  const stores = enabled.filter((mp) => !excluded.has(mp.id) && (!wanted || wanted.has(mp.id)))
  if (stores.length === 0) {
    logger.debug('Document file search found no stores in scope', {
      enabled: enabled.length,
      excluded: excluded.size,
      requested: wanted?.size ?? null,
    })
    return []
  }

  const matches = await repos.docMountFileLinks.searchFilesRanked(
    trimmed,
    stores.map((mp) => mp.id),
    limit
  )

  const storeById = new Map(stores.map((mp) => [mp.id, mp]))
  const uris = await buildDocStoreUriResolver()
  const results: DocumentFileSearchResult[] = []
  for (const match of matches) {
    const store = storeById.get(match.mountPointId)
    if (!store) continue
    const uri = uris.uriForMount(store.name, store.id, match.relativePath)
    // An address is the whole point of a result; one that cannot be built is
    // no use to the composer.
    if (!uri) continue
    results.push({
      mountPointId: store.id,
      mountPointName: store.name,
      fileId: match.fileId,
      linkId: match.id,
      fileName: match.fileName,
      relativePath: match.relativePath,
      uri,
    })
  }

  logger.debug('Document file search completed', {
    queryLength: trimmed.length,
    stores: stores.length,
    archivedVaultsExcluded: excluded.size,
    matches: matches.length,
    returned: results.length,
    limit,
    elapsedMs: Date.now() - startedAt,
  })

  return results
}
