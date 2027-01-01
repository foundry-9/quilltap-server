/**
 * "Delete and regenerate all memories": the press that starts the sweep.
 *
 * Pressing again means "stop the last sweep and start over", so the jobs
 * of an earlier one that have not finished are deleted before the new fan-out
 * is enqueued. Those jobs include the ordinary per-turn extractions, which nothing
 * else would queue again: deleting them is right only because the sweep that
 * follows covers their turns. So everything the sweep can be refused for is
 * settled first, with reads that throw when they fail.
 *
 * @module background-jobs/regenerate-all-sweep
 */

import { DomainError } from '@/lib/domain-error';
import { getRepositories } from '@/lib/repositories/factory';
import type { InstanceSettings } from '@/lib/instance-settings';
import { readConciergeSettings } from '@/lib/concierge/resolver';
import { readExtractionSettings } from '@/lib/memory/settings';
import { logger } from '@/lib/logger';
import { pickProfileId } from '@/lib/profiles/pick';
import { UNFINISHED } from '@/lib/schemas/job-status-sets';
import { enqueueMemoryRegenerateAll, type MemoryRegenerateAllPayload } from './queue-service';

/** There is no connection profile to regenerate with. Nothing was cleared. */
export class NoProfileToRegenerateWithError extends DomainError {
  constructor() {
    super('No connection profiles found. Add at least one provider connection before regenerating memories.', { status: 400, code: null });
    this.name = 'NoProfileToRegenerateWithError';
  }
}

/**
 * The profiles the sweep's calls go to: the default cheap profile, else the
 * default profile, else the first. Throws when there are none, or when they cannot be read.
 */
async function chooseProfiles(settings: InstanceSettings): Promise<MemoryRegenerateAllPayload> {
  const profiles = await getRepositories().connections.findAllOrThrow();

  const cheapDefaultId = settings.cheapLLMSettings?.defaultCheapProfileId ?? null;
  const standardProfileId = pickProfileId(profiles, { preferredId: cheapDefaultId, lastResort: 'first' });
  if (!standardProfileId) throw new NoProfileToRegenerateWithError();

  const uncensoredTextProfileId = readConciergeSettings(settings).uncensoredTextProfileId ?? null;
  const uncensoredCheap = uncensoredTextProfileId
    ? profiles.find((p) => p.id === uncensoredTextProfileId && p.isCheap === true)
    : undefined;
  const anyDangerousCheap = profiles.find((p) => p.isCheap === true && p.isDangerousCompatible === true);
  return {
    standardProfileId,
    dangerousProfileId: uncensoredCheap?.id ?? anyDangerousCheap?.id ?? standardProfileId,
  };
}

/**
 * Stop any sweep in flight and enqueue a fresh one. The chat enumeration, the
 * orphan walk and the per-chat enqueues happen in the job, so this returns in
 * milliseconds however many memories there are.
 *
 * @throws NoProfileToRegenerateWithError with nothing cleared
 * @throws InvalidSettingError when a memory setting, the background model's or the Concierge's is damaged, with nothing cleared
 * @throws whatever a failed read of the settings or the profiles threw, with nothing cleared
 */
export async function startRegenerateAll(): Promise<{ jobId: string; isNew: boolean; cleared: number }> {
  // The read every job of the sweep makes: what would stop them stops this.
  const { preferences } = await readExtractionSettings();
  const payload = await chooseProfiles(preferences);
  logger.debug('[MemoryRegenerateAll] Profiles chosen; clearing the earlier sweep', { ...payload });

  // A handler still running finishes its call, but its row is gone, so the
  // writes it buffered are dropped and what it asks of the parent from now on
  // is refused. A memory it had already saved is wiped by the fresh sweep's
  // per-chat jobs.
  // A job waiting for its retry, or paused, goes as well: it would run after
  // its chat was rebuilt and read its turn again.
  const cleared = await getRepositories().backgroundJobs.deleteByTypesAndStatuses(
    ['MEMORY_REGENERATE_ALL', 'MEMORY_REGENERATE_CHAT', 'MEMORY_EXTRACTION'],
    UNFINISHED,
    // The memories of a scene the operator closed are not a sweep's to rebuild.
    { exceptPass: 'scene-close' },
  );
  if (cleared > 0) {
    logger.info('[MemoryRegenerateAll] Cleared unfinished jobs before the fresh sweep', { cleared });
  }

  // Deduped, so a double-click does not produce two fan-outs.
  const { jobId, isNew } = await enqueueMemoryRegenerateAll(payload);
  logger.info('[MemoryRegenerateAll] Fan-out enqueued', { jobId, isNew, ...payload });
  return { jobId, isNew, cleared };
}
