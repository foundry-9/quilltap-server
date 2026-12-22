/**
 * Why a held job waits, from its type. The same rule as `holdReasonOf`
 * (`lib/schemas/job.types.ts`), which `web/` can import only as a type: that
 * module's own imports reach the server's logger and environment check.
 */

import type { BackgroundJobType, JobHoldReason } from '@/lib/schemas/job.types';

export type { JobHoldReason };

/**
 * The one reason each job type that can be held waits for. A type not listed
 * here is never written `HELD`.
 */
const HOLD_REASON_BY_TYPE: Partial<Record<BackgroundJobType, JobHoldReason>> = {
  CHARACTER_AVATAR_GENERATION: 'next-turn',
  EMBEDDING_GENERATE: 'api-key',
};

/** Why a held job waits; null for a job that is not held. */
export function jobHoldReason(job: { status: string; type: string }): JobHoldReason | null {
  if (job.status !== 'HELD') return null;
  return HOLD_REASON_BY_TYPE[job.type as BackgroundJobType] ?? 'next-turn';
}
