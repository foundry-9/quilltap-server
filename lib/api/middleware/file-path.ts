/**
 * File Path Utilities
 *
 * The one place that turns a stored file into the API path that serves it.
 * A stored file is a document-store link (refactor 4.17); its id is the link
 * id, and `GET /api/v1/files/[id]` serves its bytes by that id (or, for an
 * archived character's bundle, by the bundle's id).
 */

/**
 * Get the API path that serves a stored file.
 *
 * Always returns the API route path. This ensures files are accessible
 * in all deployment environments (local dev, Docker, etc.) since the
 * API handler resolves where the bytes are kept.
 *
 * @param file - The stored file (its link id)
 * @returns The API route path for accessing the file
 *
 * @example
 * ```ts
 * const link = await repos.docMountFileLinks.findByIdWithContent(linkId);
 * if (link) {
 *   const filepath = getFilePath(link);
 *   // Always returns '/api/v1/files/{linkId}'
 * }
 * ```
 */
export function getFilePath(file: { id: string }): string {
  return `/api/v1/files/${file.id}`;
}
