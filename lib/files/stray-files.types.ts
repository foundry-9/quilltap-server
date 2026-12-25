/**
 * What the survey of loose files says, and what settling them did.
 *
 * Types only, and no import from server code: the Angular app (5.0 port)
 * names these, and a type import of the module they serve would put the whole
 * server behind it into the browser's type-check. `stray-files.ts` re-exports every
 * one, so server code goes on importing them from there.
 *
 * @module files/stray-files.types
 */

export type StrayFileMode = 'file' | 'discard';

export interface StrayFileSurvey {
  /** Loose files in no store: `duplicateCount + uniqueCount`. */
  strayCount: number;
  duplicateCount: number;
  uniqueCount: number;
  /** Bytes held by the stray files. */
  totalSize: number;
  /** Bytes held by the unique ones — what *discard* would lose for good. */
  uniqueSize: number;
  /**
   * True while the start-up filing has not finished: the counts are then all
   * zero and nothing may be settled yet.
   */
  waitingForStartupFiling: boolean;
}

export interface StrayFileOutcome extends StrayFileSurvey {
  mode: StrayFileMode;
  /** Unique files filed into the Uploads store. */
  filed: number;
  /** Files removed: duplicates, and the unique ones under `discard`. */
  discarded: number;
  errors: string[];
}
