/**
 * Memory Maintenance Job Handler (memory refactor §3.9)
 *
 * Runs `runMaintenance` for one character in the forked child: fold
 * near-duplicates → consolidate → demote → retire → mirror, each skippable by
 * settings. Every phase's writes commit in the parent over host-RPC, whatever
 * becomes of the job, and the parent writes the `Commonplace/` mirror from the
 * committed rows (bug 208).
 * The other effects wait for the job's commit: the dispatcher's hooks
 * invalidate the frozen archives, publish `memories` and record the summary
 * this handler hands back (`setJobResult`) in the parent's ledger.
 *
 * One run per character at a time (bug 221): the claimer sees to it, by the
 * type's `serialKey`.
 *
 * A consolidation model call lost to a timeout does not fail the job — that
 * would discard every other cluster's digests with it; its rows stay
 * unconsidered and the next run retries them.
 */

import type { BackgroundJob } from '@/lib/schemas/types';
import { runMaintenance, summarizeMaintenance } from '@/lib/memory/maintenance';
import { setJobResult } from '@/lib/background-jobs/child/child-repositories-proxy';
import { logger } from '@/lib/logger';
import type { MemoryMaintenancePayload } from '../queue-service';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

/**
 * Wall-clock budget for one job's consolidation calls. The dispatcher marks a
 * job PROCESSING for more than ten minutes as stuck; a run stops issuing calls
 * after this long and commits what it has.
 */
export const MAINTENANCE_JOB_TIME_BUDGET_MS = 7 * 60 * 1000;

/**
 * Test flag: fail the job after every phase has run. Honoured only outside
 * production (`NODE_ENV !== 'production'`): a stray variable in a deployment is
 * ignored, with a warning, rather than failing every run. Every phase's writes
 * have already committed in the parent by then; only the job's summary is lost.
 */
export const MAINTENANCE_FAIL_AFTER_PLAN_ENV = 'QUILLTAP_TEST_MAINTENANCE_FAIL_AFTER_PLAN';

const log = logger.child({ module: 'jobs:memory-maintenance' });

export async function handleMemoryMaintenance(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as MemoryMaintenancePayload;
  if (!payload?.characterId) {
    log.warn('Maintenance job has no characterId; nothing to do', { jobId: job.id });
    return;
  }

  const report = await runMaintenance(
    {
      characterId: payload.characterId,
      reason: payload.reason ?? 'manual',
      ...(payload.exemptPhases ? { exemptPhases: payload.exemptPhases } : {}),
      ...(payload.phases ? { phases: payload.phases } : {}),
      ...(payload.settings ? { settings: payload.settings } : {}),
    },
    { userId: SINGLE_USER_ID, timeBudgetMs: MAINTENANCE_JOB_TIME_BUDGET_MS },
  );
  const summary = summarizeMaintenance(report);

  if (process.env[MAINTENANCE_FAIL_AFTER_PLAN_ENV] === '1') {
    if (process.env.NODE_ENV !== 'production') {
      throw new Error('Maintenance failed after planning (test flag)');
    }
    log.warn('Ignoring the maintenance fail-after-plan test flag in production', {
      jobId: job.id,
      env: MAINTENANCE_FAIL_AFTER_PLAN_ENV,
    });
  }

  setJobResult(summary);
  log.info('Maintenance job complete', {
    jobId: job.id,
    characterId: payload.characterId,
    reason: summary.reason,
    ran: summary.phases.filter((p) => p.status === 'ran').map((p) => p.phase),
    folded: summary.fold?.folded ?? null,
    digestsCreated: summary.consolidation?.digestsCreated ?? null,
    demoted: summary.demote?.demoted ?? null,
    retired: summary.retire?.retired ?? null,
    durationMs: summary.durationMs,
  });
}
