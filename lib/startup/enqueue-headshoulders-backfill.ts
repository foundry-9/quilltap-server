/**
 * Head-and-Shoulders Prompt Backfill (enqueue)
 *
 * One-time startup scan that enqueues a CHARACTER_HEADSHOULDERS_BACKFILL job for
 * every existing character that has appearance text but no
 * `headAndShouldersPrompt` yet. The avatar generator prefers that variant
 * (avatars are a head-and-shoulders crop), so backfilling it stops full-body
 * anatomy from leaking into avatar prompts and tripping image-provider
 * moderation.
 *
 * We ENQUEUE jobs rather than calling the LLM inline: per-character generation
 * must not block the startup loading screen, and a job survives a missing /
 * cold provider via retry. Gated by the `headshoulders_backfill_enqueued_v1`
 * flag in `instance_settings` so the scan runs exactly once per database. After
 * that, a start looks only at the characters that a restore brought and that are
 * owed it (`lib/characters/headshoulders-owed.ts`): nobody else is queued again.
 * Chained after `backfillCharacterVaults` + the vault file migrations so every
 * character already has a vault to write the result back into.
 *
 * @module startup/enqueue-headshoulders-backfill
 */
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { dataChangeCheck } from '@/lib/instance-settings/data-changes';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { HEADSHOULDERS_PASS, headShouldersOwed, settleHeadShoulders } from '@/lib/characters/headshoulders-owed';
import { skippedIds } from '@/lib/database/repositories/every-row';
import type { Character } from '@/lib/schemas/types';
import { enqueueCharacterHeadShouldersBackfill } from '@/lib/background-jobs/queue-service';
import { hasPhysicalDescription, isHumanoid } from '@/lib/characters/physical-description';
import { getErrorMessage } from '@/lib/error-utils';
import { forEachRow } from '@/lib/utils/for-each-row';

const logger = createServiceLogger('Startup:HeadShouldersBackfill');

export interface HeadShouldersBackfillEnqueueResult {
  scanned: number;
  enqueued: number;
  skipped: number;
  alreadyDone: boolean;
}

/** @throws when the flag, the list of those owed or the owed characters cannot be read; the next start tries again */
export async function enqueueHeadShouldersBackfill(): Promise<HeadShouldersBackfillEnqueueResult> {
  const result: HeadShouldersBackfillEnqueueResult = { scanned: 0, enqueued: 0, skipped: 0, alreadyDone: false };
  const sameData = dataChangeCheck();
  // A failed read throws: taken for "not run yet", it would queue everybody.
  const firstRun = readInstanceSettingTextSync(HEADSHOULDERS_PASS) !== 'true';
  const owed = new Set(headShouldersOwed());
  if (!firstRun && owed.size === 0) return { ...result, alreadyDone: true };

  const characters = firstRun ? await getRepositories().characters.findAll() : await owedCharacters(owed);
  result.scanned = characters.length;
  logger.info('Head-and-shoulders backfill scanning', { total: characters.length, firstRun, owed: owed.size });

  await forEachRow(characters, async (character) => {
    const outcome = await enqueueFor(character);
    if (outcome === 'queued') result.enqueued++;
    else if (outcome === 'nothing to do') result.skipped++;
    // Not when a restore or a wipe landed meanwhile: the list is another one.
    if (outcome !== 'failed' && owed.has(character.id) && sameData()) settleHeadShoulders(character.id);
  });

  // Record the flag even if zero were enqueued, so steady-state startups no-op.
  if (firstRun && sameData()) markRun();
  else if (firstRun) logger.info('The data was replaced during the head-and-shoulders backfill; not recorded as done');
  logger.info('Head-and-shoulders backfill enqueue complete', { ...result });
  return result;
}

/** The characters on the list. One that is gone comes off it; one that cannot be read now stays. */
async function owedCharacters(owed: ReadonlySet<string>): Promise<Character[]> {
  const { rows, skipped } = await getRepositories().characters.readEvery();
  const there = new Set([...rows.map((row) => row.id), ...skippedIds(skipped)]);
  // With a row whose id cannot be read, nobody can be called gone.
  if (!skipped.some(({ id }) => id === null)) {
    for (const id of owed) if (!there.has(id)) settleHeadShoulders(id);
  }
  return rows.filter((row) => owed.has(row.id));
}

async function enqueueFor(character: Character): Promise<'queued' | 'nothing to do' | 'failed'> {
  const pd = character.physicalDescription;
  // No vault: nowhere to persist the field (the job child cannot provision one).
  // Vault backfill ran earlier in the startup chain.
  if (!character.characterDocumentMountPointId || !pd) return 'nothing to do';
  // No head and shoulders to describe on a non-humanoid character.
  if (!isHumanoid(pd) || pd.headAndShouldersPrompt?.trim()) return 'nothing to do';
  if (!hasPhysicalDescription(pd, 'scene')) return 'nothing to do';
  try {
    // maxAttempts: 3: a cold job child whose plugins/provider aren't ready
    // yet should retry, not burn its one shot. Generation is idempotent.
    const { isNew } = await enqueueCharacterHeadShouldersBackfill({ characterId: character.id }, { maxAttempts: 3 });
    return isNew ? 'queued' : 'nothing to do';
  } catch (err) {
    logger.warn('Failed to enqueue head-and-shoulders backfill', { characterId: character.id, error: getErrorMessage(err) });
    return 'failed';
  }
}

function markRun(): void {
  try {
    writeInstanceSettingTextSync(HEADSHOULDERS_PASS, 'true');
  } catch (err) {
    logger.warn('Failed to record head-and-shoulders backfill flag', {
      error: getErrorMessage(err),
    });
  }
}
