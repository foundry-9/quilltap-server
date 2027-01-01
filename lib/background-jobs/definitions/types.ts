/**
 * What a job type's definition says. See `./index`.
 *
 * @module lib/background-jobs/definitions/types
 */

import type { z } from 'zod';

import type { LaneRule } from '../job-lanes';

/** Which process runs a type's handler. */
export type JobProcess = 'server' | 'child';

/**
 * Which jobs may take a request in.
 *
 * - `'pending'`: only a job not yet claimed. A handler that reads its inputs
 *   when it runs is covered by any queued job, but a job already PROCESSING
 *   has "missed the bus": it read them before this change, so the request
 *   needs a fresh job.
 * - `'active'`: a PROCESSING job takes it in too. Only where a running job
 *   provably covers a later request (the request names something immutable,
 *   or a second run would repeat the first's work).
 *
 * A request that is itself written HELD (`EnqueueJobOptions.held`) is taken in
 * by a held job alone, whatever the rule says.
 */
export type JobAbsorbs = 'pending' | 'active';

/** What a queued job does with a second request for the same work. */
export interface MergeRule<P> {
  /** What makes two jobs the same work, computed on the queued payloads as well. */
  key(payload: P): string;
  /**
   * Narrow the queue read to jobs whose payload carries the same value in
   * this field, so a busy type is not read whole on every enqueue. The key
   * must imply it.
   */
  scope?: 'chatId' | 'entityId' | 'characterId';
  /** Required, no default: see {@link JobAbsorbs}. */
  absorbs: JobAbsorbs | ((payload: P) => JobAbsorbs);
  /**
   * Whether a request may join a job of its key at all; absent, it always may.
   * For the one that asks for less than a waiting job's payload can be given.
   */
  mayJoin?(incoming: P, queued: P): boolean;
  /**
   * What the waiting job is to run instead of its own payload; null leaves it
   * as it is. For what the handler reads from the payload and the key does not
   * say: without it a merged request silently loses that part. Asked of a job
   * that has not started only: a running one has read its payload.
   */
  combine?(incoming: P, waiting: P): P | null;
  /**
   * The same for a request a job makes from its own payload, which can be older
   * than the waiting job's (`EnqueueJobOptions.keepWaitingPayload`). Absent,
   * the waiting job takes nothing from it.
   */
  combineOlder?(incoming: P, waiting: P): P | null;
  /**
   * A failed job is not tried again once a newer one of the key waits: the
   * newer takes over what the failed one was to run (`combine`), and the failed
   * one is given up as the newer is claimed. Set for every type that has a
   * serial key and more than one attempt. Without it the retry would run after
   * the newer job and have the last word.
   */
  coversFailed?: boolean;
}

/**
 * How a merge treats one payload field.
 *
 * - `'key'`: it is part of the merge key, so two merged requests agree on it.
 * - `'replaced'`: the waiting job can take the newer request's value (`combine`).
 * - `'note'`: written on the stored row by a job or a deletion, never asked for
 *   by a request. The waiting job keeps its own.
 * - `{ kept }`: the waiting job keeps its own value on purpose. The text says
 *   why nothing is lost.
 */
export type FieldRule = 'key' | 'replaced' | 'note' | { readonly kept: string };

/** What the parent does for a type when its batch has been applied. */
export type AfterCommitHookName = 'invalidate-frozen-archive' | 'record-maintenance-outcome';

/** What the parent does for a type when a job of it has failed for good. */
export type TerminalFailureHookName = 'pause-room-of-failed-turn';

interface JobDefinitionBase<P extends object, R extends JobProcess> {
  /**
   * A type whose `runsIn` is `'server'` needs a `serialKey`: a handler there
   * cannot be killed, so the key is what keeps the retry of a job that was
   * handed back from running beside the handler that has not ended.
   */
  runsIn: R;
  payload: z.ZodType<P>;
  /** The type's own entry of `JOB_TYPE_LANE`, which the browser reads too. */
  lane: LaneRule;
  /** Attempts of a job whose enqueue names no number. */
  maxAttempts: number;
  /**
   * Jobs with the same key never run side by side: the claimer passes over a
   * job while another of its key runs or waits to be applied. So the last one
   * asked for is the last to finish. Null: any number may.
   */
  serialKey: ((payload: P) => string) | null;
  /**
   * The job's main-database writes stand when those for a sibling database
   * fail: see `isMainPrimaryJobType` (`host/write-partition.ts`).
   */
  mainPrimary?: true;
  /** By name, so that both processes can load the table without the services the hooks call. */
  hooks?: {
    afterCommit?: readonly AfterCommitHookName[];
    onTerminalFailure?: readonly TerminalFailureHookName[];
  };
}

/**
 * A type whose second request can join a queued job. `fields` is total over the payload's keys.
 *
 * `R` is the process. The handler registries are typed by it (`HandlersFor`,
 * `../handlers/registry.ts`), so a type of the server's says `'server'` here too.
 */
export interface MergedJobDefinition<P extends object, R extends JobProcess = 'child'> extends JobDefinitionBase<P, R> {
  merge: MergeRule<P>;
  fields: { readonly [F in keyof Required<P>]: FieldRule };
}

/** A type whose every request gets a job of its own, with the reason. */
export interface UnmergedJobDefinition<P extends object, R extends JobProcess = 'child'> extends JobDefinitionBase<P, R> {
  merge: { readonly neverMerged: string };
  fields?: never;
}

export type JobDefinition<P extends object, R extends JobProcess = JobProcess> = MergedJobDefinition<P, R> | UnmergedJobDefinition<P, R>;

/** Whether a type's requests can join a queued job. */
export function isMergedJob<P extends object>(definition: JobDefinition<P>): definition is MergedJobDefinition<P, JobProcess> {
  return !('neverMerged' in definition.merge);
}

/** Whether two id lists of queued payloads name the same ids, in any order. */
export function sameIds(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = new Set(a ?? []);
  const right = new Set(b ?? []);
  return left.size === right.size && [...left].every(id => right.has(id));
}

/** The waiting job's rule for a payload whose one open question is the connection profile: the latest wins. */
export function latestProfile<P extends { connectionProfileId: string }>(incoming: P, waiting: P): P | null {
  return incoming.connectionProfileId !== waiting.connectionProfileId ? incoming : null;
}
