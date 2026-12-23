/**
 * The Scriptorium's writes to a document store, stated once for the store
 * list (`hooks/useDocumentStores`) and the store page
 * (`[id]/hooks/useDocumentStoreDetail`). They live in
 * `lib/library/document-stores.ts`, shared with the Angular app.
 *
 * @module app/scriptorium/document-store-requests
 */

export {
  convertCompleteMessage,
  convertDocumentStore,
  createDocumentStore,
  deconvertCompleteMessage,
  deconvertDocumentStore,
  deleteDocumentStore,
  scanCompleteMessage,
  scanDocumentStore,
  updateDocumentStore,
} from '@/lib/library/document-stores'
export type { ScanResponse } from '@/lib/library/document-stores'
