/**
 * Whether a move or a copy puts a file where it is closed to characters.
 *
 * The Librarian tells a whole chat of a move, and must not name a file its
 * characters may not know of. Where the file was says only half of it: text that
 * is Markdown by its new name has frontmatter, which it had not as `notes.txt`,
 * and a new folder can close any file (`Disguises/`).
 *
 * @module lib/services/librarian-notifications/hidden-at-new-path
 */

import { logger } from '@/lib/logger';
import type { ResolvedPath } from '@/lib/doc-edit';
import { detectNativeText } from '@/lib/mount-index/path-utils';
import { contentHiddenFromCharacters } from './writer';
import { getErrorMessage } from '@/lib/error-utils';
import { readDocument } from '@/lib/documents/core';

/** The new path, and where it leads. A caller that has not resolved it passes the path alone. */
export type NewPath = Pick<ResolvedPath, 'relativePath' | 'diskRelativePath' | 'entryRelativePath'>;

/** Whether a file with this text is closed to characters at a path. */
export function textHiddenAtNewPath(content: string, { relativePath, diskRelativePath, entryRelativePath }: NewPath): boolean {
  const hidden = (text: string) => contentHiddenFromCharacters(text, relativePath, diskRelativePath, entryRelativePath);
  return hidden('') || (detectNativeText(relativePath) === 'markdown' && hidden(content));
}

/**
 * {@link textHiddenAtNewPath} for a file about to move. Asked of the text, and
 * before the move: in the job child a move in a database store is only buffered,
 * and in a folder-backed store the file is indexed after the answer has gone.
 * A file that cannot be read counts as closed: the index closes it too
 * (`moveFileLink`), and nothing says that it is open.
 */
export async function fileHiddenAtNewPath(source: ResolvedPath, to: NewPath): Promise<boolean> {
  if (textHiddenAtNewPath('', to)) return true;
  if (detectNativeText(to.relativePath) !== 'markdown') return false;
  try {
    return textHiddenAtNewPath((await readDocument(source)).content, to);
  } catch (error) {
    logger.warn('A file could not be read for its policy at its new path; its move is not announced', {
      mountPointId: source.mountPointId, from: source.relativePath, to: to.relativePath, error: getErrorMessage(error),
    });
    return true;
  }
}
