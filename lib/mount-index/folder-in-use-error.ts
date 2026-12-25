/**
 * The refusal of a recursive folder delete over files in use. Apart from
 * `file-op-error.ts` because its type reaches the repositories, and that
 * module is a leaf the Angular app's build may load.
 *
 * @module mount-index/folder-in-use-error
 */

import type { FileAssociation } from '@/lib/files/get-file-associations';
import { FileOpError } from './file-op-error';

/** Files in the folder are in use; carries the uses, and nothing was deleted. */
export class FolderInUseError extends FileOpError {
  constructor(
    folder: string,
    public associations: FileAssociation
  ) {
    super(`Folder holds files that are in use: ${folder}`, 'CONFLICT');
    this.name = 'FolderInUseError';
  }
}
