/**
 * The one door that says a character was given text of a file closed to embedding.
 *
 * A file's `embed: false` keeps its text from the embedding provider, and what a
 * character writes after reading it may repeat it. So whoever hands out the text of a
 * store's file, in a tool's answer or as an excerpt that Quilltap puts into a prompt by
 * itself, names the file to {@link noteFileText}. Where the file is closed, the lines
 * written from then on are marked (`lib/process/closed-file-text.ts`).
 *
 * Three ways of getting a file's text are left out on purpose, and do not call it: what
 * a person attaches, points at with `#` or opens in Document Mode, and what Quilltap
 * always gives a character whole (its `Core/` folder and its groups', an Atlas entry that
 * is always on, the files that are fields of a character or an item). One line of Document
 * Mode is marked all the same: the Librarian's note of a save, which quotes the file. It
 * marks itself alone, so the save asks {@link isTextOfClosedFile} and not `noteFileText`.
 *
 * A search by meaning needs no call: `chunksToFind` keeps closed files out of its answer.
 * `closed-file-text.test.ts` in `__tests__/unit/architecture/` holds who calls it.
 *
 * @module mount-index/closed-file-text
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { policyFor } from '@/lib/doc-edit/document-policy';
import { hasClosedFileText, isWritingLines, noteClosedFileText } from '@/lib/process/closed-file-text';
import { isFileClosedToEmbedding } from './chunks-to-embed';
import { detectNativeText } from './path-utils';

const logger = createServiceLogger('MountIndex:ClosedFileText');

/** A file whose text was given out. */
export interface GivenFile {
  /** Absent for a file in no store, which then goes by its own text, and is closed without it. */
  mountPointId?: string | null;
  relativePath: string;
  /** The file's whole text, where the caller has it: what it asks for itself counts too. */
  text?: string | null;
}

/**
 * Say that text of these files was given to a character by `by` (a tool's name, or what
 * put the excerpt into the prompt). Nothing is asked where no line is being written, or
 * when the lines are marked already. Never throws: a file that cannot be asked about
 * counts as closed.
 */
export async function noteFileText(files: readonly GivenFile[], by: string): Promise<void> {
  if (files.length === 0 || !isWritingLines() || hasClosedFileText()) return;
  const asked = new Set<string>();
  for (const file of files) {
    const { mountPointId, relativePath, text } = file;
    const key = `${mountPointId ?? ''}\n${relativePath}`;
    const isNew = !asked.has(key);
    asked.add(key);
    const closed = isNew ? await isTextOfClosedFile(file, by) : closesItself(relativePath, text);
    if (!closed) continue;
    noteClosedFileText();
    logger.debug('Text of a file closed to embedding was given out; the lines written from here on are marked', {
      by, mountPointId: mountPointId ?? null,
    });
    return;
  }
  logger.debug('Text of files that are open to embedding was given out', { by, files: asked.size });
}

/**
 * Whether a text is that of a file closed to embedding: by its own words, or by what is
 * known of the file. Never throws: a file that cannot be asked about counts as closed.
 */
export async function isTextOfClosedFile({ mountPointId, relativePath, text }: GivenFile, by: string): Promise<boolean> {
  return closesItself(relativePath, text)
    || (mountPointId ? isClosed(mountPointId, relativePath, by) : typeof text !== 'string');
}

/** Text was given out of stores, and nobody can say of which files: that counts as closed. */
export function noteTextOfUnknownFiles(by: string): void {
  if (!isWritingLines() || hasClosedFileText()) return;
  noteClosedFileText();
  logger.debug('Text of files that cannot be named was given out; the lines written from here on are marked', { by });
}

/** Whether the text of a Markdown file asks for it itself, whatever its entry says. */
function closesItself(relativePath: string, text: string | null | undefined): boolean {
  return typeof text === 'string' && detectNativeText(relativePath) === 'markdown' && !policyFor(relativePath, 'markdown', text).embed;
}

async function isClosed(mountPointId: string, relativePath: string, by: string): Promise<boolean> {
  try {
    return await isFileClosedToEmbedding(mountPointId, relativePath);
  } catch (error) {
    logger.warn('Could not tell whether a file is closed to embedding; it counts as closed', {
      by, mountPointId, error: getErrorMessage(error),
    });
    return true;
  }
}
