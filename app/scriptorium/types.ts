/**
 * Document Stores Page Types
 *
 * Shared types for the document stores list and detail page components.
 */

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
  errors: Array<{ relativePath: string; error: string }>
}

export interface DeconvertResult {
  mountPointId: string
  filesWritten: number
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

export interface UseDocumentStoresReturn {
  stores: DocumentStore[]
  loading: boolean
  error: string | null
  /** Re-read the list in place (no loading flip). */
  fetchStores: () => Promise<void>
  createStore: (data: CreateDocumentStoreData) => Promise<DocumentStore | null>
  updateStore: (id: string, data: UpdateDocumentStoreData) => Promise<DocumentStore | null>
  deleteStore: (id: string) => Promise<boolean>
  scanStore: (id: string) => Promise<{ scanResult: ScanResult; embeddingJobsEnqueued: number } | null>
  convertStore: (id: string) => Promise<ConvertResult | null>
  deconvertStore: (id: string, targetPath: string) => Promise<DeconvertResult | null>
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

