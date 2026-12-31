/**
 * Every repair a file from an older version may need, in the order of their
 * migrations (`migrations/scripts/index.ts`), which is the order they run in.
 * A migration names its own as `carriedRows` (`migrations/types.ts`);
 * `carried-rows-declared.test.ts` holds this list and those together.
 *
 * @module migrations/lib/row-repairs
 */

import { seatAnnotations } from './annotation-seats';
import { dateImportedChatSeats } from './chat-dates';
import { closeMarkdownFiles, closeOtherTextFiles } from './closed-files';
import { resetDefaultPrefill } from './default-prefill';
import { redateMemoriesFromSource, rezoneMemoryDates } from './memory-dates';
import { symmetrizeMemoryLinks } from './memory-links';
import { refileMissingFolders } from './missing-folders';
import type { RowRepair } from './types';

export type * from './types';

export const ROW_REPAIRS: readonly RowRepair[] = [
  rezoneMemoryDates,
  redateMemoriesFromSource,
  symmetrizeMemoryLinks,
  resetDefaultPrefill,
  refileMissingFolders,
  seatAnnotations,
  closeMarkdownFiles,
  closeOtherTextFiles,
  dateImportedChatSeats,
];
