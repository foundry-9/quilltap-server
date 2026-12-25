/**
 * The one rule for a caller-supplied path inside a store.
 *
 * Every mount write applies it before it files a link (server modules import
 * it from `path-utils.ts`), and the CLI runs it from its core bundle
 * (`lib/cli-core/index.ts`), so that a preview looks up the path the server
 * will act on.
 *
 * Pure: Node's `path` and the error class, no logger.
 *
 * @module mount-index/relative-path
 */

import path from 'path';
import { FileOpError } from './file-op-error';

/**
 * Normalise a caller-supplied relative path: collapse `./` and redundant
 * separators, strip leading/trailing slashes, and reject `..` traversal.
 * Throws `FileOpError('INVALID_PATH')` on a traversing path, and on an empty
 * one unless `allowRoot` is set — then the store root comes back as `''`.
 * Trailing slashes are stripped so folder paths match the form that
 * `folder-paths.ts` writes into `doc_mount_folders.path`.
 *
 * Backslashes become separators before anything is collapsed, so the result
 * is a fixed point: normalising it again changes nothing. (Collapsed first,
 * `.\x.md` came out as `./x.md` and a doubled backslash as `//`.)
 */
export function normaliseRelativePath(input: string, opts: { allowRoot?: boolean } = {}): string {
  const normalised = path.posix
    .normalize((input || '.').replace(/\\/g, '/'))
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  if (!normalised || normalised === '.') {
    if (opts.allowRoot) return '';
    throw new FileOpError(`Invalid relative path: ${input}`, 'INVALID_PATH');
  }
  if (normalised.split('/').includes('..')) {
    throw new FileOpError(`Path traversal not allowed: ${input}`, 'INVALID_PATH');
  }
  return normalised;
}
