'use client'

/**
 * UploadsStoreBrowser — the Scriptorium's folder browser on the Quilltap
 * Uploads store, where everything filed outside a project lives (chat
 * attachments, pasted images, reports, restored and imported files). The
 * Files page and the attachment picker's General source are both this.
 *
 * The store list (`GET /api/v1/mount-points`) marks the row with
 * `isUploadsStore`; nothing finds the store by name.
 *
 * @module components/document-browser/UploadsStoreBrowser
 */

import { useDocumentStoresQuery } from '@/lib/hooks/use-document-stores'
import { DocumentStoreBrowser, type DocumentStoreBrowserProps } from './DocumentStoreBrowser'

interface UploadsStoreRow {
  id: string
  isUploadsStore?: boolean
}

const pickUploadsStoreId = (stores: UploadsStoreRow[]): string | null =>
  stores.find((store) => store.isUploadsStore)?.id ?? null

/** The id of the Quilltap Uploads store, once known (null when it was never provisioned). */
export function useUploadsStoreId(options?: { enabled?: boolean }) {
  const query = useDocumentStoresQuery<UploadsStoreRow, string | null>({
    select: pickUploadsStoreId,
    enabled: options?.enabled,
  })
  return { storeId: query.data ?? null, isLoading: query.isLoading, isError: query.isError }
}

export type UploadsStoreBrowserProps = Omit<DocumentStoreBrowserProps, 'storeId'>

export function UploadsStoreBrowser(props: UploadsStoreBrowserProps) {
  const { storeId, isLoading, isError } = useUploadsStoreId()

  if (isLoading) {
    return <p className="qt-text-small qt-text-muted p-4">Fetching the general shelves…</p>
  }
  if (isError || !storeId) {
    return (
      <p className="qt-text-small qt-text-muted p-4">
        {isError
          ? 'The general shelves could not be reached just now.'
          : 'The general shelves have not been built yet. A restart of Quilltap ought to raise them.'}
      </p>
    )
  }
  return <DocumentStoreBrowser key={storeId} storeId={storeId} {...props} />
}
