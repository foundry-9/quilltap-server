/**
 * Where a file the user is about to upload is already stored (#659).
 *
 * The browser hashes the file (SHA-256, Web Crypto) and asks the server's one
 * content lookup, `GET /api/v1/files?action=find-by-sha256`. A failed hash or
 * lookup answers an empty list, so an upload never waits on this check.
 *
 * @module library/stored-copies
 */

import { apiFetch } from '@/lib/query/fetcher'
import type { StoredContentMatch, StoredContentMatchesResponse } from '@/lib/api/contract/responses/files'

/** The SHA-256 of a file's bytes, as lowercase hex. */
export async function sha256OfBlob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Every stored copy of this file's exact bytes, in any store; empty when none or when the check fails. */
export async function findStoredCopies(file: Blob): Promise<StoredContentMatch[]> {
  try {
    const sha256 = await sha256OfBlob(file)
    const answer = await apiFetch<StoredContentMatchesResponse>(
      `/api/v1/files?action=find-by-sha256&sha256=${encodeURIComponent(sha256)}`,
    )
    return answer.matches
  } catch (error) {
    console.debug('[StoredCopies] Content check skipped', { error })
    return []
  }
}
