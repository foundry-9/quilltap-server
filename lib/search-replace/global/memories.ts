/**
 * Search & Replace over the Commonplace Book.
 *
 * The rewriting itself is `rewriteMemories`, shared with the per-chat and
 * per-character wizard; this handler finds the candidates and keeps the tally.
 *
 * An archived character is a tombstone and its memories are left alone.
 *
 * @module search-replace/global/memories
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import type { Memory } from '@/lib/schemas/types';
import { forEachRow } from '@/lib/utils/for-each-row';
import { planMemoryRewrite } from '../memory-plan';
import { embeddingStopNote, rewriteMemories } from '../memory-rewrite';
import type { TargetOutcome, TargetPreview } from '../types';
import {
  OutcomeTally,
  PreviewTally,
  type ProgressReporter,
  type ReplaceRun,
  type ReplaceTargetHandler,
} from './handler';

const log = logger.child({ module: 'search-replace:global:memories' });

const IDS = ['memories'] as const;

interface Candidates {
  memories: Memory[];
  /** Character id → name, for the rows' labels. */
  names: Map<string, string>;
}

/**
 * The memories that may hold the term, less those of archived characters.
 * The repository read is a case-folding prefilter; the matcher decides.
 */
async function candidateMemories(run: ReplaceRun): Promise<Candidates> {
  const repos = getRepositories();
  const prefilter = run.matcher.prefilterText;
  let memories: Memory[];
  if (prefilter === null) {
    log.debug('No prefilter for this term; reading every memory');
    memories = await repos.memories.findAllOrThrow();
  } else {
    memories = await repos.memories.findMemoriesWithText(null, null, prefilter);
  }

  // Strict reads throughout: a failed read must land in the engine's "could
  // not be rewritten" note, not read as "no memory holds the term" (or, for
  // the archive list, as "no character is archived").
  const archived = new Set(
    (await repos.characters.findAllRawOrThrow()).filter((row) => row.archivedAt).map((row) => row.id),
  );
  const kept = memories.filter((memory) => !archived.has(memory.characterId));
  const names = await repos.characters.findNamesByIds(Array.from(new Set(kept.map((m) => m.characterId))));
  log.debug('Collected candidate memories', {
    candidates: memories.length,
    ofArchivedCharacters: memories.length - kept.length,
  });
  return { memories: kept, names };
}

function memoryLabel(memory: Memory, names: Map<string, string>): string {
  return `Memory of ${names.get(memory.characterId) ?? 'an unknown character'}`;
}

export const memoriesHandler: ReplaceTargetHandler<'memories'> = {
  ids: IDS,

  async scan(run: ReplaceRun): Promise<TargetPreview[]> {
    const tally = new PreviewTally('memories');
    const { memories, names } = await candidateMemories(run);
    await forEachRow(memories, (memory) => {
      const plan = planMemoryRewrite(memory, run.matcher, tally.samplesWanted > 0 ? 1 : 0);
      if (!plan) return;
      const location = memoryLabel(memory, names);
      tally.add(plan.occurrences, plan.excerpts.map(({ field, excerpt }) => ({ location, field, excerpt })));
    });
    return [tally.done()];
  },

  async apply(run: ReplaceRun, _wanted, report: ProgressReporter): Promise<TargetOutcome[]> {
    const tally = new OutcomeTally('memories');
    const { memories, names } = await candidateMemories(run);

    const outcome = await rewriteMemories(memories, run.matcher, run.userId, (event, position, planned) => {
      const label = memoryLabel(event.memory, names);
      switch (event.kind) {
        case 'changed':
          tally.changed(event.plan.occurrences, { reembedded: event.reembedded ? 1 : 0 });
          break;
        case 'embedding-failed':
          tally.fail(`${label} was left unchanged: its new text could not be embedded (${event.message})`);
          break;
        case 'refused':
          tally.fail(`${label} was left unchanged (${event.reason})`);
          break;
        case 'error':
          tally.fail(`${label}: ${event.message}`);
          break;
        case 'gone':
          break;
      }
      report('memories', position, planned);
    }, run.stopRequested);
    if (outcome.stoppedForEmbedding) tally.note(embeddingStopNote(outcome));
    return [tally.done()];
  },
};
