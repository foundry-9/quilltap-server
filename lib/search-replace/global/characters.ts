/**
 * Search & Replace over characters' own text: names, aliases, the
 * vantage-point fields, first messages, example dialogues, physical
 * descriptions, system prompts and scenarios.
 *
 * Which fields are covered and how they are written is `planCharacterRewrite`
 * / `applyCharacterRewrite`, shared with a character's own Rename / Replace.
 * An archived character is a tombstone and is never rewritten; a character
 * whose vault cannot be read is not in the list at all (`findAll` drops
 * it), so nothing is written over files that could not be read.
 *
 * @module search-replace/global/characters
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import type { Character } from '@/lib/schemas/character.types';
import { yieldToEventLoop } from '@/lib/utils/sleep';
import { applyCharacterRewrite, characterRewriteIsEmpty, planCharacterRewrite } from '../character-plan';
import type { TargetOutcome, TargetPreview } from '../types';
import {
  errorText,
  OutcomeTally,
  PreviewTally,
  type ProgressReporter,
  type ReplaceRun,
  type ReplaceTargetHandler,
} from './handler';

const log = logger.child({ module: 'search-replace:global:characters' });

const IDS = ['characters'] as const;

async function liveCharacters(): Promise<Character[]> {
  const characters = await getRepositories().characters.findAll();
  return characters.filter((character) => !character.archivedAt);
}

export const charactersHandler: ReplaceTargetHandler<'characters'> = {
  ids: IDS,

  async scan(run: ReplaceRun): Promise<TargetPreview[]> {
    const tally = new PreviewTally('characters');
    for (const character of await liveCharacters()) {
      await yieldToEventLoop();
      const plan = planCharacterRewrite(character, [run.matcher]);
      if (characterRewriteIsEmpty(plan)) continue;
      const owner = `Character: ${character.name}`;
      tally.add(
        plan.fieldOccurrences + plan.physicalOccurrences,
        plan.hits.slice(0, Math.max(0, tally.samplesWanted)).flatMap((hit) =>
          hit.matcher.excerpts(hit.before, 1).map((excerpt) => ({
            // A prompt or scenario names itself; say whose it is.
            location: hit.location === owner ? owner : `${owner} · ${hit.location}`,
            field: hit.field,
            excerpt,
          })),
        ),
      );
    }
    return [tally.done()];
  },

  async apply(run: ReplaceRun, _wanted, report: ProgressReporter): Promise<TargetOutcome[]> {
    const tally = new OutcomeTally('characters');
    const repos = getRepositories();
    const characters = await liveCharacters();

    for (let i = 0; i < characters.length; i++) {
      // As in the messages pass: synchronous writes, so give the server a turn
      // (and a Stop request a way in) before each character.
      await yieldToEventLoop();
      if (run.stopRequested()) {
        log.debug('Stopped before the next character', { done: i, characters: characters.length });
        break;
      }
      const character = characters[i];
      if (!characterRewriteIsEmpty(planCharacterRewrite(character, [run.matcher]))) {
        try {
          // Read again: the character may have been edited, archived or
          // deleted since the list was read.
          const current = await repos.characters.findById(character.id);
          const plan = current && !current.archivedAt ? planCharacterRewrite(current, [run.matcher]) : null;
          if (plan && !characterRewriteIsEmpty(plan)) {
            await applyCharacterRewrite(repos, character.id, plan);
            // The vault files the rewrite touched are re-chunked and queued for
            // embedding by their own writes.
            tally.changed(plan.fieldOccurrences + plan.physicalOccurrences, { queued: 1 });
            log.debug('Replaced text in a character', {
              characterId: character.id,
              fields: Object.keys(plan.update),
              scenarios: plan.scenarios.length,
              systemPrompts: plan.systemPrompts.length,
            });
          } else {
            log.debug('Character no longer has anything to rewrite', { characterId: character.id, found: !!current });
          }
        } catch (error) {
          tally.fail(`Character "${character.name}": ${errorText(error)}`);
          log.error('Could not replace text in a character', { characterId: character.id, error: errorText(error) });
        }
      }
      report('characters', i + 1, characters.length);
    }
    return [tally.done()];
  },
};
