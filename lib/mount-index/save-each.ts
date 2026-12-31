/**
 * The writes of one save, one after another, with a true word about one that stops
 * in the middle.
 *
 * A save of several documents asks for all of them before the first
 * (`guardDocumentWrites`), so a store that takes no write refuses it whole. A store
 * that is switched off, or whose conversion begins, between two of the writes
 * still stops the save there. The writes made by then stand, and the refusal of
 * the one that was not made says of itself that nothing was written. Here it is
 * answered with what was saved.
 *
 * @module mount-index/save-each
 */

import { logger } from '@/lib/logger';
import { FileOpError, isStoreShut } from './file-op-error';

const NAMED = 3;

/** A save that a store stopped after part of it was made. */
export class PartlySavedError extends FileOpError {
  static readonly NAME = 'PartlySavedError';
  /** What a character is told (`isStoreShut`): no store and no path. */
  readonly forCharacter = 'The place where this is kept stopped taking changes in the middle of this save. Part of it was saved and the rest was not. Do not try again in this turn; its owner can see the reason in the Scriptorium.';

  constructor(readonly saved: readonly string[], readonly why: string) {
    const more = saved.length - NAMED;
    super(
      `${why} The save had begun by then: ${saved.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''} ${saved.length === 1 ? 'was' : 'were'} saved, and the rest was not.`,
      'CONFLICT',
    );
    this.name = PartlySavedError.NAME;
  }
}

/** The refusal `error` of a save that had made the writes `saved` before it; any other error, or nothing saved, is answered as it is. */
export function afterSaving(error: unknown, saved: readonly string[]): unknown {
  if (saved.length === 0 || !isStoreShut(error)) return error;
  const told = (error as Error) instanceof PartlySavedError ? (error as unknown as PartlySavedError) : null;
  logger.warn('A save was stopped in the middle: a store takes no write any more', { saved, error: error.message });
  return new PartlySavedError([...new Set([...saved, ...(told?.saved ?? [])])], told?.why ?? error.message.replace(/ Nothing was written\.$/, ''));
}

/** Write documents one after another. `before` is the text of one that is there already: written as it was, it is no change. */
export async function saveEach<T extends { relativePath: string; content: string; before?: string | null }>(
  documents: readonly T[],
  write: (document: T, index: number) => Promise<unknown>,
): Promise<void> {
  const saved: string[] = [];
  for (const [index, document] of documents.entries()) {
    try {
      await write(document, index);
    } catch (error) {
      throw afterSaving(error, saved);
    }
    if (document.before !== document.content) saved.push(document.relativePath);
  }
}
