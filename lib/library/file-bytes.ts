/**
 * A file the app serves, as bytes in hand: for a viewer that reads the file
 * itself (pdf.js), where an address in the page will not do.
 *
 * @module lib/library/file-bytes
 */

/** Throws when the answer is not a success. */
export async function fetchFileBytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url, { credentials: 'include' })
  if (!response.ok) throw new Error(`Failed to fetch file: ${response.status}`)
  return response.arrayBuffer()
}
