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
 * - Every store that may be read is searched, character vaults included — except the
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
import type { StoresNotSearched } from '@/lib/schemas/search.types'
import { resolveSearchableStores, storesNotSearched } from './searchable-stores'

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
  /** Search only these stores (still subject to the rules of `resolveSearchableStores`). */
  mountPointIds?: string[]
}

/**
 * Find documents whose file name or path contains `query`, best match first.
 * An empty query finds nothing. What could not be read is said beside the results.
 */
export async function searchDocumentFiles(
  query: string,
  opts: DocumentFileSearchOptions = {}
): Promise<{ results: DocumentFileSearchResult[] } & StoresNotSearched> {
  const startedAt = Date.now()
  const trimmed = query.trim()
  if (trimmed.length === 0) return { results: [] }

  const limit = Math.max(
    1,
    Math.min(opts.limit ?? DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT, DOCUMENT_FILE_SEARCH_MAX_LIMIT)
  )

  const repos = getRepositories()
  // Every store that may be read but the vaults of archived characters, narrowed to
  // the stores asked for; fails closed, as the search bar does.
  const searchable = await resolveSearchableStores({
    only: opts.mountPointIds,
  })
  const { stores, readableCount, excludedCount } = searchable
  const notSearched = storesNotSearched(searchable)
  if (stores.length === 0) {
    logger.debug('Document file search found no stores in scope', {
      readable: readableCount,
      excluded: excludedCount,
      requested: opts.mountPointIds?.length ?? null,
      ...notSearched,
    })
    return { results: [], ...notSearched }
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
    storesExcluded: excludedCount,
    ...notSearched,
    matches: matches.length,
    returned: results.length,
    limit,
    elapsedMs: Date.now() - startedAt,
  })

  return { results, ...notSearched }
}
