/**
 * Document Stores Page Types
 *
 * Shared types for the document stores list and detail page components. The
 * records are `lib/library/document-stores.ts`'s, shared with the Angular app.
 */

import type {
  ConvertResult,
  CreateDocumentStoreData,
  DeconvertResult,
  DocumentStore,
  ScanResult,
  UpdateDocumentStoreData,
} from '@/lib/library/document-stores'

export type {
  ConvertResult,
  CreateDocumentStoreData,
  DeconvertResult,
  DocumentStore,
  ScanResult,
  UpdateDocumentStoreData,
} from '@/lib/library/document-stores'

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
