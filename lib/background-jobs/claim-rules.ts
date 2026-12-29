/**
 * What the claimer has to know of the job definitions, as the repository asks
 * for it (`ClaimFilter`): which jobs may not run beside one that runs, which
 * rows this build cannot run, and which failed jobs a newer one replaces.
 *
 * The dispatcher is the one production caller of `claimNextJob` and passes
 * these with every claim.
 *
 * @module lib/background-jobs/claim-rules
 */

import type { ClaimFilter } from '@/lib/database/repositories/background-jobs.repository';
import { BackgroundJobTypeEnum, type BackgroundJob } from '@/lib/schemas/job.types';
import { definitionOf, isMergedJob, type JobDefinition, type JobProcess } from './definitions';

type AnyPayload = Record<string, unknown>;

/** The definition of a queued job's type, for payloads as they are stored. */
const ruleOf = (type: string) => definitionOf(type) as unknown as JobDefinition<AnyPayload> | undefined;

/** The key of the jobs that may not run beside this one; null when any may. */
export function serialKeyOf(job: Pick<BackgroundJob, 'type' | 'payload'>): string | null {
  return ruleOf(job.type)?.serialKey?.(job.payload) ?? null;
}

/**
 * The rules for one claim. `running` are the jobs that hold their subject: the
 * ones in the process, and the ones whose result is still to be applied.
 */
export function claimRules(process: JobProcess, running: Iterable<BackgroundJob>, onGivenUp: () => void): ClaimFilter {
  const busyKeys = new Set<string>();
  for (const job of running) {
    const key = serialKeyOf(job);
    if (key !== null) busyKeys.add(key);
  }
  return {
    types: BackgroundJobTypeEnum.options.filter(type => definitionOf(type)?.runsIn === process),
    busyKeys,
    serialKeyOf,
    payloadFaults(job) {
      const parsed = ruleOf(job.type)?.payload.safeParse(job.payload);
      return parsed && !parsed.success ? parsed.error.issues.map(issue => ['payload', ...issue.path].map(String).join('.')) : [];
    },
    coverRuleOf(job) {
      const definition = ruleOf(job.type);
      if (!definition || !isMergedJob(definition) || !definition.merge.coversFailed) return null;
      const { merge } = definition;
      const key = merge.key(job.payload);
      return {
        scope: merge.scope,
        isSameWork: other => merge.key(other.payload) === key,
        combine: (newer, older) => merge.combine?.(newer, older) ?? older,
      };
    },
    onGivenUp,
  };
}
