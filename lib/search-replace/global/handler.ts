/**
 * What a class of record must provide to take part in the Library's Search &
 * Replace, and the tallies every class reports with.
 *
 * A handler serves one or more classes from the catalogue
 * (`lib/search-replace/targets.ts`). It serves several when one pass over the
 * data answers for all of them: a chat's messages are read once for both the
 * spoken lines and the staff's, and a store is walked once for documents,
 * letters, Atlas entries and the rest.
 *
 * `scan` writes nothing. `apply` rewrites through the class's own write door
 * and never throws for one bad record: it records the failure and goes on.
 * It walks its records with `forEachRow(untilStopped(records, run.stopRequested), …)`
 * and returns its tallies as they stand once a stop has been asked for.
 *
 * @module search-replace/global/handler
 */

import type { TextMatcher } from '../text-matcher';
import type { ReplaceTargetId } from '../targets';
import type { ReplaceSample, TargetOutcome, TargetPreview } from '../types';
import { getErrorMessage } from '@/lib/error-utils';
import { withoutDiskPaths } from '@/lib/public-error-text';

/** Occurrences shown per class in a preview. */
export const SAMPLES_PER_TARGET = 8;
/** Failures spelled out per class in a result; the rest are only counted. */
export const ERRORS_PER_TARGET = 20;

/** One search and replace, as every handler sees it. */
export interface ReplaceRun {
  matcher: TextMatcher;
  userId: string;
  /**
   * True once a stop has been asked for (#441). `apply` checks it before each
   * record and returns what it has done so far; `scan` never stops.
   */
  stopRequested(): boolean;
}

/** Records handled so far for a class, out of how many. */
export type ProgressReporter = (targetId: ReplaceTargetId, done: number, total: number) => void;

export interface ReplaceTargetHandler<Id extends ReplaceTargetId = ReplaceTargetId> {
  /** The classes this handler serves. */
  readonly ids: readonly Id[];
  /** Count what a replace would change in the wanted classes. Writes nothing. */
  scan(run: ReplaceRun, wanted: ReadonlySet<ReplaceTargetId>): Promise<TargetPreview[]>;
  /** Rewrite the wanted classes. One entry per wanted class, in `ids` order. */
  apply(
    run: ReplaceRun,
    wanted: ReadonlySet<ReplaceTargetId>,
    report: ProgressReporter,
  ): Promise<TargetOutcome[]>;
}

/** Accumulates one class's preview. */
export class PreviewTally {
  private records = 0;
  private occurrences = 0;
  private readonly samples: ReplaceSample[] = [];
  private readonly notes: string[] = [];

  constructor(readonly id: ReplaceTargetId) {}

  /** How many more samples this class will take. */
  get samplesWanted(): number {
    return SAMPLES_PER_TARGET - this.samples.length;
  }

  /** One record that would change. */
  add(occurrences: number, samples: readonly ReplaceSample[] = []): void {
    this.records++;
    this.occurrences += occurrences;
    for (const sample of samples) {
      if (this.samples.length >= SAMPLES_PER_TARGET) break;
      this.samples.push(sample);
    }
  }

  note(text: string): void {
    if (!this.notes.includes(text)) this.notes.push(text);
  }

  done(): TargetPreview {
    return {
      id: this.id,
      records: this.records,
      occurrences: this.occurrences,
      samples: this.samples,
      notes: this.notes,
    };
  }
}

/** Accumulates one class's result. */
export class OutcomeTally {
  private recordsChanged = 0;
  private occurrences = 0;
  private reembedded = 0;
  private reembedQueued = 0;
  private errorCount = 0;
  private readonly errors: string[] = [];
  private readonly notes: string[] = [];

  constructor(readonly id: ReplaceTargetId) {}

  /** One record rewritten. */
  changed(occurrences: number, embeddings: { reembedded?: number; queued?: number } = {}): void {
    this.recordsChanged++;
    this.occurrences += occurrences;
    this.reembedded += embeddings.reembedded ?? 0;
    this.reembedQueued += embeddings.queued ?? 0;
  }

  /** Several records rewritten at once (a chat's messages). */
  changedMany(records: number, occurrences: number, embeddings: { reembedded?: number; queued?: number } = {}): void {
    this.recordsChanged += records;
    this.occurrences += occurrences;
    this.reembedded += embeddings.reembedded ?? 0;
    this.reembedQueued += embeddings.queued ?? 0;
  }

  /** One record that could not be rewritten. */
  fail(message: string): void {
    this.errorCount++;
    if (this.errors.length < ERRORS_PER_TARGET) this.errors.push(withoutDiskPaths(message));
  }

  note(text: string): void {
    if (!this.notes.includes(text)) this.notes.push(text);
  }

  done(): TargetOutcome {
    return {
      id: this.id,
      recordsChanged: this.recordsChanged,
      occurrences: this.occurrences,
      reembedded: this.reembedded,
      reembedQueued: this.reembedQueued,
      errors: this.errors,
      errorCount: this.errorCount,
      notes: this.notes,
    };
  }
}

/** The message of a thrown value, for a failure line. */
export function errorText(error: unknown): string {
  return getErrorMessage(error);
}
