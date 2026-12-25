/**
 * Why a held job waits.
 *
 * Split out of `lib/schemas/job.types.ts` (5.0 port, A6), which re-exports
 * everything here. This module imports only types, so the Angular app can
 * import it at run time; `job.types.ts` cannot be, because its schema imports
 * reach the server's logger.
 *
 * @module schemas/job-hold
 */

import type { BackgroundJobType } from './job.types';

/**
 * What a held job waits for. `next-turn`: its chat's next turn (an automatic
 * avatar refresh, #598). `api-key`: an API key for the embedding profile it
 * names, whose provider needs one (#648).
 */
export type JobHoldReason = 'next-turn' | 'api-key';

/**
 * The one reason each job type that can be held waits for. A type not listed
 * here is never written `HELD`.
 */
const HOLD_REASON_BY_TYPE: Partial<Record<BackgroundJobType, JobHoldReason>> = {
  CHARACTER_AVATAR_GENERATION: 'next-turn',
  EMBEDDING_GENERATE: 'api-key',
};

/**
 * Is this job held (status `HELD`)? The claimer never takes a held job;
 * releasing it moves it to `PENDING`. Client-safe.
 */
export function isHeld(job: { status: string }): boolean {
  return job.status === 'HELD';
}

/**
 * Why a held job waits, from its type; null for a job that is not held.
 * Client-safe.
 */
export function holdReasonOf(job: { status: string; type: string }): JobHoldReason | null {
  if (!isHeld(job)) return null;
  return HOLD_REASON_BY_TYPE[job.type as BackgroundJobType] ?? 'next-turn';
}

/**
 * Is this job still held for its chat's next turn? Client-safe.
 */
export function isHeldForNextTurn(job: { status: string; type: string }): boolean {
  return holdReasonOf(job) === 'next-turn';
}

/**
 * Is this job held until its embedding profile has an API key? Client-safe.
 */
export function isHeldForApiKey(job: { status: string; type: string }): boolean {
  return holdReasonOf(job) === 'api-key';
}
