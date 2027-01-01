/**
 * The Scriptorium's document stores, without a UI: the record the store list
 * reads, the writes to a store, the two forms' bodies, and the words worked out
 * from an answer. The Scriptorium's screens
 * (`web/src/app/surfaces/scriptorium/`) bind these to the query cache.
 *
 * Each request goes through `apiFetch`, so a refusal throws an
 * `ApiFetchError` whose `apiErrorMessage` is the server's own sentence (a
 * taken name, a conversion already running). What each caller does to the
 * cache around a request — an optimistic status, a re-read — stays the
 * caller's.
 *
 * Browser-safe.
 *
 * @module lib/library/document-stores
 */

import { storeIsFrozen, storeOutOfSight } from '@/lib/mount-index/capabilities'
import { apiFetch } from '@/lib/query/fetcher'

// ---------------------------------------------------------------------------
// The records
// ---------------------------------------------------------------------------

export interface DocumentStore {
  id: string
  name: string
  /**
   * Names the store used to carry, oldest first. An address written under one
   * still reaches the store, until another store takes that name.
   */
  formerNames?: string[]
  basePath: string
  mountType: 'filesystem' | 'obsidian' | 'database'
  storeType: 'documents' | 'character'
  includePatterns: string[]
  excludePatterns: string[]
  /** Off means that the store is frozen, which is what a person sees it called. */
  enabled: boolean
  lastScannedAt: string | null
  scanStatus: 'idle' | 'scanning' | 'error'
  lastScanError: string | null
  conversionStatus: 'idle' | 'converting' | 'deconverting' | 'error'
  conversionError: string | null
  fileCount: number
  chunkCount: number
  totalSizeBytes: number
  embeddedChunkCount: number
  /**
   * Whether the store may be written out to a folder: false for one that has to
   * stay in the database (a character's vault, a project's own store, Quilltap
   * General) or is a folder already. Absent when the server could not tell, and from the
   * answer to a create or an edit.
   */
  mayDeconvert?: boolean
  /**
   * True for a store every instance has (Quilltap General, say) that an earlier
   * version moved out to a folder, where Quilltap does not use it: Convert
   * brings it back. Absent as `mayDeconvert` is.
   */
  strandedInFolder?: boolean
  /**
   * True for Quilltap General, Quilltap Uploads and Lantern Backgrounds, which
   * cannot be frozen. Absent as `mayDeconvert` is.
   */
  builtIn?: boolean
  /** True for the vault of an archived character, which takes nothing new. Absent as `mayDeconvert` is. */
  ownerArchived?: boolean
  createdAt: string
  updatedAt: string
}

export interface ConvertResult {
  mountPointId: string
  filesMigrated: number
  filesAlreadyInDatabase?: number
  documentsWritten: number
  blobsWritten: number
  filesSkipped: number
  /** Files that stay in the folder only, because an uploaded file has the same path. */
  leftBesideUploads?: string[]
  errors: Array<{ relativePath: string; error: string }>
}

export interface DeconvertResult {
  mountPointId: string
  filesWritten: number
  /** Folders made on disk, empty ones included. */
  foldersWritten: number
  blobsWritten: number
  bytesWritten: number
  errors: Array<{ relativePath: string; error: string }>
}

export interface ScanResult {
  filesScanned: number
  filesNew: number
  filesModified: number
  filesDeleted: number
  chunksCreated: number
  errors: Array<{ file: string; error: string }>
}

export interface CreateDocumentStoreData {
  name: string
  /** Absolute path for filesystem/obsidian mounts; empty string for database. */
  basePath: string
  mountType?: 'filesystem' | 'obsidian' | 'database'
  storeType?: 'documents' | 'character'
  includePatterns?: string[]
  excludePatterns?: string[]
  enabled?: boolean
}

export interface UpdateDocumentStoreData {
  name?: string
  basePath?: string
  mountType?: 'filesystem' | 'obsidian' | 'database'
  storeType?: 'documents' | 'character'
  includePatterns?: string[]
  excludePatterns?: string[]
  enabled?: boolean
}

// ---------------------------------------------------------------------------
// The writes
// ---------------------------------------------------------------------------

const JSON_HEADERS = { 'Content-Type': 'application/json' }

const storeUrl = (id: string, action?: string): string =>
  `/api/v1/mount-points/${encodeURIComponent(id)}${action ? `?action=${action}` : ''}`

/** What a scan answers. */
export interface ScanResponse {
  scanResult: ScanResult
  embeddingJobsEnqueued: number
  /** The files were indexed, and something after that failed. */
  warning?: string
}

/** What a conversion into the database answers. */
export interface ConvertResponse {
  convertResult: ConvertResult
  previousBasePath?: string
}

/** Create a store. `warning` is set when it was made but something needs attention. */
export function createDocumentStore(data: CreateDocumentStoreData) {
  return apiFetch<{ mountPoint: DocumentStore; warning?: string }>('/api/v1/mount-points', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  })
}

/** Edit a store's settings. */
export function updateDocumentStore<T = DocumentStore>(id: string, data: UpdateDocumentStoreData) {
  return apiFetch<{ mountPoint: T }>(storeUrl(id), {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  })
}

export function deleteDocumentStore(id: string) {
  return apiFetch<{ warning?: string }>(storeUrl(id), { method: 'DELETE' })
}

export function scanDocumentStore(id: string) {
  return apiFetch<ScanResponse>(storeUrl(id, 'scan'), { method: 'POST' })
}

export function convertDocumentStore(id: string) {
  return apiFetch<ConvertResponse>(storeUrl(id, 'convert'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({}),
  })
}

export function deconvertDocumentStore(id: string, targetPath: string) {
  return apiFetch<{ deconvertResult: DeconvertResult }>(storeUrl(id, 'deconvert'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ targetPath }),
  })
}

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

/** The toast after a scan. */
export function scanCompleteMessage(result: ScanResponse): string {
  const files = result.scanResult.filesScanned
  const jobs = result.embeddingJobsEnqueued
  const scanned = `Scan complete: ${files} ${files === 1 ? 'file' : 'files'} scanned`
  if (result.warning) return `${scanned}. ${result.warning}`
  return `${scanned}, ${jobs} embedding ${jobs === 1 ? 'job' : 'jobs'} queued`
}

/** The toast after a conversion into the database. */
export function convertCompleteMessage({ convertResult: cr, previousBasePath }: ConvertResponse): string {
  const partsA = [
    `${cr.filesMigrated} file${cr.filesMigrated === 1 ? '' : 's'} migrated`,
  ]
  if (cr.blobsWritten > 0) partsA.push(`${cr.blobsWritten} binary blob${cr.blobsWritten === 1 ? '' : 's'}`)
  if (cr.filesSkipped > 0) partsA.push(`${cr.filesSkipped} skipped`)
  if (cr.errors.length > 0) partsA.push(`${cr.errors.length} error${cr.errors.length === 1 ? '' : 's'}`)
  const suffix = previousBasePath
    ? `. Your original files at ${previousBasePath} remain on disk and are yours to keep or delete.`
    : '. Your original files remain on disk.'
  const left = cr.leftBesideUploads ?? []
  const leftBehind = left.length > 0
    ? ` Not in the store, because an uploaded file has the same name: ${left.slice(0, 3).join(', ')}${left.length > 3 ? ` and ${left.length - 3} more` : ''}.`
    : ''
  return `Converted to database: ${partsA.join(', ')}${suffix}${leftBehind}`
}

/**
 * The toast after a store was written out to a folder. A deconvert that could
 * not write every file is refused outright (the store stays as it was), so a
 * result here is always a complete one.
 */
export function deconvertCompleteMessage(dr: DeconvertResult, targetPath: string): string {
  const parts = [`${dr.filesWritten} document${dr.filesWritten === 1 ? '' : 's'}`]
  if (dr.foldersWritten > 0) parts.push(`${dr.foldersWritten} folder${dr.foldersWritten === 1 ? '' : 's'}`)
  if (dr.blobsWritten > 0) parts.push(`${dr.blobsWritten} blob${dr.blobsWritten === 1 ? '' : 's'}`)
  return `Deconverted to filesystem: ${parts.join(', ')} written to ${targetPath}`
}

/**
 * What deleting a store is asked with. A database-backed store keeps its
 * documents only here; a filesystem or Obsidian store mirrors a folder, which
 * the deletion leaves alone.
 */
export function deleteStoreQuestion(storeId: string, stores: readonly DocumentStore[]): string {
  const isDatabaseBacked = stores.find((store) => store.id === storeId)?.mountType === 'database'
  return (
    'Delete this document store? All indexed files, text chunks, and embeddings will be permanently removed. ' +
    (isDatabaseBacked
      ? 'This store keeps its documents inside Quilltap and nowhere else, so deleting it destroys the only copy of them.'
      : 'The original files on disk will not be affected.')
  )
}

// ---------------------------------------------------------------------------
// The forms
// ---------------------------------------------------------------------------

/** What the Create and Edit forms hold; the patterns as they are typed. */
export interface DocumentStoreForm {
  name: string
  mountType: DocumentStore['mountType']
  storeType: DocumentStore['storeType']
  basePath: string
  includePatterns: string
  excludePatterns: string
}

function parsePatterns(raw: string): string[] {
  return raw.split(',').map(p => p.trim()).filter(Boolean)
}

function samePatterns(a: string[], b: string[] | undefined): boolean {
  const other = b ?? []
  return a.length === other.length && a.every((p, i) => p === other[i])
}

type SwitchedStore = Pick<DocumentStore, 'enabled' | 'builtIn' | 'conversionStatus' | 'mountType' | 'lastScannedAt'>

/** What the Frozen badge says when it is pointed at. */
export const frozenHint = (store: SwitchedStore): string =>
  storeOutOfSight(store) === null
    ? 'Read and searched as ever, and kept exactly as it stands'
    : 'Kept exactly as it stands, and not to be read just yet'

/** What the Archived badge says when it is pointed at. */
export const ARCHIVED_OWNER_HINT = 'The vault of a character who rests in the archive: nothing new is let in until they are rehydrated'

/**
 * What a store's own page and card say beside its Frozen badge, when there is more
 * to say than that: a built-in store that an older version froze, and a store
 * whose folder no scan has finished yet (it came from an import or a backup, or was
 * frozen too soon).
 */
export function frozenNotice(store: SwitchedStore): string | null {
  if (!storeIsFrozen(store)) return null
  if (store.builtIn && storeOutOfSight(store) === 'never-opened') {
    return 'This store is one of the house\u2019s own, found frozen, and the folder it names has not been scanned here yet. Nothing in that folder can be read, and Quilltap can enter none of its records here, until the thaw. Look over the path; if it is the right folder, press Edit and untick Frozen: a scan will set out at once, and the store will not consent to be frozen again.'
  }
  if (store.builtIn) {
    return 'This store is one of the house\u2019s own, and somebody has left it frozen. Quilltap can enter none of its records here until the thaw. Press Edit and untick Frozen; it will not consent to be frozen again.'
  }
  if (storeOutOfSight(store) === 'never-opened') {
    return 'The folder this store names has not been scanned here yet, and until it has, nothing in that folder can be read, by you or by your characters. Look over the path, and if it is a folder you know, press Edit and untick Frozen: a scan will set out at once.'
  }
  return null
}

/** The body a new store is made with. */
export function newStoreBody(form: DocumentStoreForm): CreateDocumentStoreData {
  const isDatabaseBacked = form.mountType === 'database'
  const data: CreateDocumentStoreData = {
    name: form.name,
    basePath: isDatabaseBacked ? '' : form.basePath,
    mountType: form.mountType,
    storeType: form.storeType,
  }
  if (!isDatabaseBacked) {
    if (form.includePatterns.trim()) data.includePatterns = parsePatterns(form.includePatterns)
    if (form.excludePatterns.trim()) data.excludePatterns = parsePatterns(form.excludePatterns)
  }
  return data
}

/**
 * The body an edit sends: only what changed (#169). A field the operator
 * never touched must not be re-sent, so an edit can never unfreeze a
 * frozen store or reclassify its type by accident.
 */
export function storeChanges(store: DocumentStore, form: DocumentStoreForm & { enabled: boolean }): UpdateDocumentStoreData {
  const isDatabaseBacked = store.mountType === 'database'
  const data: UpdateDocumentStoreData = {}
  if (form.name !== store.name) data.name = form.name
  if (form.mountType !== store.mountType) data.mountType = form.mountType
  if (form.storeType !== store.storeType) data.storeType = form.storeType
  if (form.enabled !== store.enabled) data.enabled = form.enabled
  const nextBasePath = isDatabaseBacked ? '' : form.basePath
  if (nextBasePath !== (store.basePath ?? '')) data.basePath = nextBasePath

  if (!isDatabaseBacked) {
    // An emptied field is sent as an empty list, so patterns can be cleared.
    const includePatterns = parsePatterns(form.includePatterns)
    const excludePatterns = parsePatterns(form.excludePatterns)
    if (!samePatterns(includePatterns, store.includePatterns)) data.includePatterns = includePatterns
    if (!samePatterns(excludePatterns, store.excludePatterns)) data.excludePatterns = excludePatterns
  }
  return data
}
