/**
 * The pictures that the text of chat lines names, for a character's delete.
 * What counts as naming one is `picture-references.ts`, as for the gallery.
 * Server-only.
 *
 * @module files/pictures-in-lines
 */

import type { RepositoryContainer } from '@/lib/repositories/factory';
import { forEachRow } from '@/lib/utils/for-each-row';
import { pictureReferencesIn, type PictureReference } from './picture-references';

export interface PictureInLine {
  chatId: string;
  reference: PictureReference;
}

/** How many stored lines one look at the lines outside the index covers. */
const LINES_PER_LOOK = 1000;

const referencesOf = (lines: ReadonlyArray<{ chatId: string; content: string }>): PictureInLine[] =>
  lines.flatMap(({ chatId, content }) => pictureReferencesIn(content).map((reference) => ({ chatId, reference })));

/**
 * A reader of every picture that a line of any chat names. What the characters
 * said is found through the message index and read anew each time. The lines that
 * are not in it (the staff's, announcements, any it has not caught up with) have
 * to be decoded one by one, with turns for other work between; they are read the
 * first time and kept.
 * So make one reader for a piece of work, and let it go with it.
 *
 * The reader throws when the lines cannot be read.
 */
export function pictureLineReader(repos: Pick<RepositoryContainer, 'chats'>): () => Promise<PictureInLine[]> {
  let unindexed: PictureInLine[] | null = null;
  return async () => {
    if (!unindexed) {
      const found: PictureInLine[] = [];
      const last = await repos.chats.findLastLineNumber();
      const starts = Array.from({ length: Math.ceil(last / LINES_PER_LOOK) }, (_, n) => n * LINES_PER_LOOK);
      await forEachRow(starts, async (after) => {
        found.push(...referencesOf(await repos.chats.findUnindexedLinesWithImages(after, after + LINES_PER_LOOK)));
      });
      unindexed = found;
    }
    return [...unindexed, ...referencesOf(await repos.chats.findSaidLinesNamingPictures())];
  };
}
