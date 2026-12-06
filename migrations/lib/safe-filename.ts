/**
 * The filename rule the 2.x storage-key restructure used.
 *
 * Kept for the two `restructure-file-storage` migrations, which must go on
 * producing exactly the keys they produced when they first ran. Nothing in the
 * application names files this way any more: uploads live in document stores,
 * whose leaf names come from `sanitizeLeafName`.
 */

/** Path separators, control characters and Windows-reserved characters. */
const UNSAFE_FILENAME_CHARS = /[\/\\:*?"<>|\x00-\x1f\x7f]/g;

/**
 * Make a filename safe for cross-platform filesystem storage: keeps casing
 * and spaces, replaces unsafe characters, collapses runs of underscores, and
 * trims leading and trailing underscores and dots.
 */
export function safeFilename(filename: string): string {
  let safe = filename.replace(UNSAFE_FILENAME_CHARS, '_');
  safe = safe.replace(/_{2,}/g, '_');
  safe = safe.replace(/^[_.]+/, '').replace(/[_.]+$/, '');
  return safe || 'unnamed';
}
