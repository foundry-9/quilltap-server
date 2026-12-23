/// <reference path="../../../../types/quilltap-bridge.d.ts" />
/**
 * A file the API answers with, read as a blob: the counterpart of `apiFetch`
 * for a response that is not JSON. A refusal throws the same `ApiFetchError`,
 * carrying the server's error body, so it is worded by `apiErrorMessage`.
 *
 * A refusal whose body is not JSON throws what reading it threw, as a dropped
 * connection does, so a caller can tell "the server said no" from "there was
 * no answer to read".
 */

import { ApiFetchError } from '@/lib/query/fetcher';

// Saving the bytes is shared with React; it needs the desktop bridge's types, referenced above.
export { triggerDownload } from '@/lib/download-utils';

export async function apiFetchBlob(url: string, init?: RequestInit): Promise<Blob> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const info: unknown = await response.json();
    throw new ApiFetchError(`Request to ${url} failed: ${response.status} ${response.statusText}`, response.status, info);
  }
  return response.blob();
}
