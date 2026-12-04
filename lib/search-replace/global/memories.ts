/**
 * Search & Replace over the Commonplace Book.
 *
 * Every rewrite goes through `updateMemory`, the hand-edit door: it embeds
 * the new text first and writes text and vector together, so a memory is
 * never left with a vector that describes its old wording, and one whose new
 * text cannot be embedded is left exactly as it was (bug 233).
 *
 * An archived character is a tombstone and its memories are left alone.
 *
 * @module search-replace/global/memories
 */

import { getRepositories } from '@/lib/repositories/factory';
import { updateMemory } from '@/lib/memory/admission';
import { logger } from '@/lib/logger';
import type { Memory } from '@/lib/schemas/types';
import { planMemoryRewrite } from '../memory-plan';
import type { TargetOutcome, TargetPreview } from '../types';
import {
  errorText,
  OutcomeTally,
  PreviewTally,
  type ProgressReporter,
  type ReplaceRun,
  type ReplaceTargetHandler,
} from './handler';

const log = logger.child({ module: 'search-replace:global:memories' });

const IDS = ['memories'] as const;

/**
 * After this many memories in a row fail to embed, the embedding provider is
 * taken to be down and the rest are left for another run: each attempt waits
 * out a provider timeout, and thousands of them would hold the run for hours.
 */
const EMBEDDING_FAILURE_LIMIT = 5;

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
    memories = await repos.memories.findAll();
  } else {
    memories = await repos.memories.findMemoriesWithText(null, null, prefilter);
  }

  const archived = new Set(
    (await repos.characters.findAllRaw()).filter((row) => row.archivedAt).map((row) => row.id),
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
    for (const memory of memories) {
      const plan = planMemoryRewrite(memory, run.matcher, tally.samplesWanted > 0 ? 1 : 0);
      if (!plan) continue;
      const location = memoryLabel(memory, names);
      tally.add(plan.occurrences, plan.excerpts.map(({ field, excerpt }) => ({ location, field, excerpt })));
    }
    return [tally.done()];
  },

  async apply(run: ReplaceRun, _wanted, report: ProgressReporter): Promise<TargetOutcome[]> {
    const tally = new OutcomeTally('memories');
    const { memories, names } = await candidateMemories(run);
    const planned = memories
      .map((memory) => ({ memory, plan: planMemoryRewrite(memory, run.matcher) }))
      .filter((entry): entry is { memory: Memory; plan: NonNullable<ReturnType<typeof planMemoryRewrite>> } => entry.plan !== null);

    let embeddingFailuresInARow = 0;
    for (let i = 0; i < planned.length; i++) {
      const { memory, plan } = planned[i];
      const label = memoryLabel(memory, names);
      try {
        const outcome = await updateMemory(memory.characterId, memory.id, plan.patch, { userId: run.userId });
        if (outcome.ok) {
          embeddingFailuresInARow = 0;
          // Keywords are not part of the embedded text; a change to them alone embeds nothing.
          const reembedded = plan.patch.content !== undefined || plan.patch.summary !== undefined ? 1 : 0;
          tally.changed(plan.occurrences, { reembedded });
          log.debug('Replaced text in a memory', {
            memoryId: memory.id,
            characterId: memory.characterId,
            fields: Object.keys(plan.patch),
            reembedded: reembedded === 1,
          });
        } else if (outcome.reason === 'embedding-failed') {
          embeddingFailuresInARow++;
          tally.fail(`${label} was left unchanged: its new text could not be embedded (${outcome.message})`);
          log.warn('Memory left unchanged: its new text could not be embedded', {
            memoryId: memory.id,
            characterId: memory.characterId,
            error: outcome.message,
          });
        } else if (outcome.reason === 'not-found') {
          // Retired while the replace ran: nothing left to rewrite.
          log.debug('Memory gone before it could be rewritten', { memoryId: memory.id });
        } else {
          tally.fail(`${label} was left unchanged (${outcome.reason})`);
          log.warn('Memory left unchanged', { memoryId: memory.id, reason: outcome.reason });
        }
      } catch (error) {
        tally.fail(`${label}: ${errorText(error)}`);
        log.error('Could not replace text in a memory', { memoryId: memory.id, error: errorText(error) });
      }
      report('memories', i + 1, planned.length);

      if (embeddingFailuresInARow >= EMBEDDING_FAILURE_LIMIT) {
        const remaining = planned.length - (i + 1);
        tally.note(
          `Stopped after ${EMBEDDING_FAILURE_LIMIT} memories in a row could not be embedded: the embedding provider is not answering. ` +
            `${remaining.toLocaleString('en-US')} more ${remaining === 1 ? 'memory was' : 'memories were'} not attempted. Run the replace again once it is back.`,
        );
        log.warn('Stopped replacing in memories: the embedding provider is not answering', {
          attempted: i + 1,
          remaining,
        });
        break;
      }
    }
    return [tally.done()];
  },
};
