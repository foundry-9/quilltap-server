/**
 * The name a database-backed store keeps a binary file under.
 *
 * The store converts bitmaps to WebP and renames them to match, so the path a
 * writer gives is not always the path the file lands at. This module is the
 * naming half of that rule, without the conversion (`blob-transcode.ts`), so
 * a caller that must know the name beforehand can ask: `doc_write_blob`'s
 * gate, and the CLI's `stores write` and `stores copy` previews, which run it from
 * the core bundle (`lib/cli-core/index.ts`).
 *
 * Pure: Node's `path` and nothing else, no logger.
 *
 * @module lib/mount-index/stored-blob-path
 */

import path from 'path';

// MIME types that sharp can reliably decode and we want to transcode to WebP.
// image/webp is deliberately absent — it is handled separately, because only
// the LOSSLESS variant is worth re-encoding (see `blob-transcode.ts`).
export const TRANSCODABLE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/tiff',
  'image/avif',
]);

/**
 * Best-effort MIME type from a path extension. Used when a write has no
 * caller-supplied MIME (e.g. cross-storage byte copies and CLI writes).
 */
export function mimeForExtension(relativePath: string): string {
  const ext = path.extname(relativePath).toLowerCase();
  switch (ext) {
    case '.md':
    case '.markdown':
      return 'text/markdown; charset=utf-8';
    case '.txt':
      return 'text/plain; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.jsonl':
    case '.ndjson':
      return 'application/jsonl; charset=utf-8';
    case '.webp':
      return 'image/webp';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.pdf':
      return 'application/pdf';
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Rewrite a blob's relativePath so the extension matches the storedMimeType.
 * Callers pass the user-chosen path (e.g. images/portrait.png); if we
 * transcode to WebP we rename the stored relativePath to images/portrait.webp
 * so Markdown references resolve predictably.
 */
export function normaliseBlobRelativePath(
  relativePath: string,
  storedMimeType: string
): string {
  if (storedMimeType !== 'image/webp') return relativePath;
  if (relativePath.toLowerCase().endsWith('.webp')) return relativePath;
  const lastDot = relativePath.lastIndexOf('.');
  if (lastDot === -1 || lastDot < relativePath.lastIndexOf('/')) {
    return `${relativePath}.webp`;
  }
  return `${relativePath.slice(0, lastDot)}.webp`;
}

/**
 * Every path a blob handed over at `relativePath` with this MIME type may end
 * up stored under, without transcoding anything: the path as given, the
 * `.webp` rename, or both.
 *
 * A writer that must pass a gate on the stored path *before* the bytes reach
 * the pipeline (`doc_write_blob`) cannot know which it will be: a bitmap is
 * renamed when the transcode succeeds and kept under its own name when sharp
 * cannot decode it (or the path is a theme draft's). Such a writer checks
 * every path returned here, and the pipeline remains the only transcoder.
 *
 * - not an image the pipeline converts: the path as given;
 * - exactly `image/webp`: always the `.webp` name (`normaliseBlobRelativePath`
 *   renames on the stored type, converted or not);
 * - a convertible bitmap (or a WebP type spelled with parameters or capitals):
 *   both.
 */
export function possibleStoredBlobPaths(relativePath: string, mimeType: string): string[] {
  const mime = mimeType.trim().toLowerCase().split(';')[0];
  if (mime !== 'image/webp' && !TRANSCODABLE_MIME_TYPES.has(mime)) return [relativePath];
  const renamed = normaliseBlobRelativePath(relativePath, 'image/webp');
  if (mimeType === 'image/webp' || renamed === relativePath) return [renamed];
  return [renamed, relativePath];
}
