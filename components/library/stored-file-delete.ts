'use client'

/**
 * React's binding of the one stored-file delete (`lib/library/stored-file-delete.ts`):
 * the confirmation is `showConfirmation`.
 *
 * @module components/library/stored-file-delete
 */

import { showConfirmation } from '@/lib/alert'
import { requestStoredFileDelete, type DeleteStoredFileRequestOptions } from '@/lib/library/stored-file-delete'

export {
  describeStoredFileUses,
  onlyInChat,
  storedFileUsesOf,
  withDissociate,
  type DeleteStoredFileRequestOptions,
  type StoredFileUses,
} from '@/lib/library/stored-file-delete'

export function deleteStoredFileRequest(
  url: string,
  fileName: string,
  opts: DeleteStoredFileRequestOptions = {},
): Promise<'deleted' | 'kept'> {
  return requestStoredFileDelete(showConfirmation, url, fileName, opts)
}
