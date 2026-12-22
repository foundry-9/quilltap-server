/**
 * The `#` document typeahead's search, apart from any editor: what a document
 * is as the server lists it, and when one search term is the same query as
 * another, still being typed. Shared by React's `DocReferenceTypeaheadPlugin`
 * and the Angular editor's `docRefTypeaheadPlugin`.
 *
 * @module lib/doc-references/search
 */

/** One document as `?action=search-files` returns it. */
export interface DocReferenceCandidate {
  mountPointId: string
  mountPointName: string
  fileId: string
  linkId: string
  fileName: string
  relativePath: string
  uri: string
}

/** Whether one search term narrows or widens the other — the same query, still being typed. */
export function isSameQueryInProgress(previous: unknown, current: string): boolean {
  if (typeof previous !== 'string' || previous.length === 0 || current.length === 0) return false
  const a = previous.toLowerCase()
  const b = current.toLowerCase()
  return a.startsWith(b) || b.startsWith(a)
}
