/**
 * The files of its own that Quilltap puts beside a document while it saves it,
 * known by their names alone. A crash leaves them.
 *
 *  - The temporary file with the new text (`lib/files/atomic-write.ts`). A document
 *    that was there ({@link documentOfTemporary}) still has its old text. One left by
 *    the first save of a new document has no document beside it, and holds all that
 *    was written of it. A scan names those that no running save owns
 *    ({@link isLeftBehind}), and says which kind each is.
 *  - The **safety copy** with the old text (`disk-write.ts`), of a file that can
 *    only be written in place. After a crash it can be the only whole copy, so
 *    nothing in Quilltap deletes it: a scan names it in the log, and a person decides.
 *
 * Neither is a document. No scan indexes them (their type is none the indexer
 * reads), the folder watcher does not hear of them, and they are closed to
 * characters: their names do not say what closes the file they are copies of.
 *
 * @module mount-index/write-leftovers
 */

import path from 'path';
import { randomUUID } from 'crypto';
import { isAtomicWriteTemp } from '@/lib/files/atomic-write-core';
import { processSingleton } from '@/lib/utils/process-singleton';

const SAFETY_COPY_SUFFIX = '.qtkeep';

/** The longest file name every common disk takes, in bytes. */
const LONGEST_NAME = 255;

/** A new name beside `absolutePath` for the safety copy of the file there. A long file name is cut to fit. */
export function safetyCopyPathFor(absolutePath: string): string {
  const tail = `.${randomUUID()}${SAFETY_COPY_SUFFIX}`;
  let name = '';
  for (const character of path.basename(absolutePath)) {
    if (Buffer.byteLength(`.${name}${character}${tail}`) > LONGEST_NAME) break;
    name += character;
  }
  return path.join(path.dirname(absolutePath), `.${name}${tail}`);
}

/** Whether a path is that of a safety copy. */
export const isSafetyCopy = (relativePath: string): boolean =>
  /^\..+\.[0-9a-f-]{36}\.qtkeep$/.test(path.basename(relativePath));

/** The path of the document that a temporary file was to become: `Letters/.notes.md.<uuid>.qtwrite` is of `Letters/notes.md`. */
export const documentOfTemporary = (relativePath: string): string =>
  path.join(path.dirname(relativePath), path.basename(relativePath).replace(/^\.(.*)\.[0-9a-f-]{36}\.qtwrite$/, '$1'));

/** The names of the temporary files that saves of this process are writing now (`disk-write.ts`). */
export const temporaryFilesInUse = (): Set<string> =>
  processSingleton('mount-index.disk-write.temporary-files', () => new Set<string>());

/** How long a temporary file must have been left alone to belong to no save: the job child's are not in {@link temporaryFilesInUse}. */
const LEFT_ALONE_MS = 60_000;

/** Whether a temporary file, last changed at `mtimeMs`, was left by a save that is over: a crash, or a stop of the server. */
export function isLeftBehind(name: string, mtimeMs: number, now = Date.now()): boolean {
  if (temporaryFilesInUse().has(path.basename(name))) return false;
  return mtimeMs < now - process.uptime() * 1000 || mtimeMs < now - LEFT_ALONE_MS;
}

/** Whether a path is that of a file Quilltap makes beside a document while it saves it, and a crash leaves. */
export const isWriteLeftover = (relativePath: string): boolean =>
  isSafetyCopy(relativePath) || isAtomicWriteTemp(path.basename(relativePath));
