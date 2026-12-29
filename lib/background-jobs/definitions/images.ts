/**
 * The jobs that make pictures, and the prompt for a portrait.
 *
 * @module lib/background-jobs/definitions/images
 */

import { JOB_PAYLOAD_SCHEMAS, type JobPayloads } from '@/lib/schemas/job-payloads';
import type { EquippedSlots } from '@/lib/schemas/wardrobe.types';
import { JOB_TYPE_LANE } from '../job-lanes';
import { sameIds, type MergedJobDefinition } from './types';

type StoryBackgroundPayload = JobPayloads['STORY_BACKGROUND_GENERATION'];
type AvatarPayload = JobPayloads['CHARACTER_AVATAR_GENERATION'];

/**
 * The painters a waiting "Try uncensored" job and a second press exclude
 * between them. Such a job also excludes its own image profile, so the waiting
 * one's joins the list when the second press names another (L363). An ordinary
 * job excludes only its own.
 */
function excludedPainters(incoming: StoryBackgroundPayload, waiting: StoryBackgroundPayload): string[] {
  const replacedPainter = incoming.forceUncensored && waiting.imageProfileId !== incoming.imageProfileId
    ? [waiting.imageProfileId]
    : [];
  return Array.from(new Set([
    ...(waiting.excludeImageProfileIds ?? []),
    ...replacedPainter,
    ...(incoming.excludeImageProfileIds ?? []),
  ]));
}

/**
 * The handler reads the chat when it runs, so a queued job of the same kind
 * covers the request and a running one does not. The image profile, the cast,
 * the scene and the project it reads from the payload, so a request that
 * differs in one of them takes the waiting job's place: the latest wins, and
 * one picture is made. Painters to exclude add up.
 *
 * The kind is in the key: a "Try uncensored" request must never be absorbed by
 * an ordinary pending job for the chat, which would keep its own payload and
 * paint on the moderated painter again (#681).
 */
export const STORY_BACKGROUND_GENERATION: MergedJobDefinition<StoryBackgroundPayload> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.STORY_BACKGROUND_GENERATION,
  lane: JOB_TYPE_LANE.STORY_BACKGROUND_GENERATION,
  maxAttempts: 3,
  merge: {
    key: p => `${p.chatId}:${p.forceUncensored ? 'uncensored' : 'plain'}`,
    scope: 'chatId',
    absorbs: 'pending',
    combine: (incoming, waiting) => {
      const excludeImageProfileIds = excludedPainters(incoming, waiting);
      const differs = incoming.imageProfileId !== waiting.imageProfileId
        || !sameIds(incoming.characterIds, waiting.characterIds)
        || (incoming.sceneContext ?? '') !== (waiting.sceneContext ?? '')
        || (incoming.projectId ?? null) !== (waiting.projectId ?? null)
        || !sameIds(excludeImageProfileIds, waiting.excludeImageProfileIds);
      if (!differs) return null;
      return { ...incoming, ...(excludeImageProfileIds.length > 0 ? { excludeImageProfileIds } : {}) };
    },
    coversFailed: true,
  },
  serialKey: p => `STORY_BACKGROUND_GENERATION:${p.chatId}`,
  fields: {
    chatId: 'key',
    imageProfileId: 'replaced',
    characterIds: 'replaced',
    sceneContext: 'replaced',
    projectId: 'replaced',
    forceUncensored: 'key',
    excludeImageProfileIds: 'replaced',
  },
};

/** A fitting-room outfit as a comparable string; null for "what the character wears". */
function outfitOverrideKey(slots: EquippedSlots | null | undefined): string | null {
  if (!slots) return null;
  return JSON.stringify(Object.entries(slots).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * The handler reads the worn outfit and the carried objects when it runs, so
 * one queued job covers any later change to those. The image profile, the
 * fitting-room outfit and `force` it reads from the payload, so a request that
 * differs in one of them takes the waiting job's place (#901): the latest
 * request wins, and one portrait is drawn. The exception is an automatic
 * request, which never overwrites a waiting reroll the operator asked for. A
 * running job has already built its prompt, so a change made after that point
 * needs a fresh job.
 *
 * An automatic refresh (`awaitingTurn`) is written HELD until the chat's next
 * turn, and a held job takes in only such requests. A manual regenerate is
 * never absorbed by one, which would park the button's request, nor by one
 * released since, which is PENDING with `awaitingTurn` still set: hence the key.
 */
export const CHARACTER_AVATAR_GENERATION: MergedJobDefinition<AvatarPayload> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.CHARACTER_AVATAR_GENERATION,
  lane: JOB_TYPE_LANE.CHARACTER_AVATAR_GENERATION,
  maxAttempts: 3,
  merge: {
    key: p => `${p.chatId}:${p.characterId}:${p.awaitingTurn === true ? 'held' : 'now'}`,
    scope: 'chatId',
    absorbs: 'pending',
    combine: (incoming, waiting) => {
      if (waiting.force === true && incoming.force !== true) return null;
      const differs = incoming.imageProfileId !== waiting.imageProfileId
        || (incoming.force === true) !== (waiting.force === true)
        || outfitOverrideKey(incoming.equippedSlotsOverride) !== outfitOverrideKey(waiting.equippedSlotsOverride);
      return differs ? incoming : null;
    },
    coversFailed: true,
  },
  serialKey: p => `CHARACTER_AVATAR_GENERATION:${p.chatId}:${p.characterId}`,
  fields: {
    chatId: 'key',
    characterId: 'key',
    imageProfileId: 'replaced',
    equippedSlotsOverride: 'replaced',
    force: 'replaced',
    awaitingTurn: 'key',
  },
};

/**
 * The handler reads the item when it runs, so one queued job already covers
 * any later edit. A running one has already built its prompt. The next waits for
 * it, whatever chat it was asked from: an item shows one picture, the last bound.
 *
 * One attempt: a refusal or a provider failure would only be paid for again.
 */
export const WARDROBE_ITEM_IMAGE_GENERATION: MergedJobDefinition<JobPayloads['WARDROBE_ITEM_IMAGE_GENERATION']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.WARDROBE_ITEM_IMAGE_GENERATION,
  lane: JOB_TYPE_LANE.WARDROBE_ITEM_IMAGE_GENERATION,
  maxAttempts: 1,
  merge: { key: p => `${p.chatId}:${p.itemId}`, scope: 'chatId', absorbs: 'pending' },
  serialKey: p => `WARDROBE_ITEM_IMAGE_GENERATION:${p.itemId}`,
  fields: {
    chatId: 'key',
    characterId: { kept: 'An item is in one wardrobe, so two requests for it name the same character.' },
    itemId: 'key',
  },
};

/**
 * The job fills a prompt the character lacks, and a second run would only find
 * it filled, so a running one covers the request. Generation is idempotent and
 * retries are harmless.
 */
export const CHARACTER_HEADSHOULDERS_BACKFILL: MergedJobDefinition<JobPayloads['CHARACTER_HEADSHOULDERS_BACKFILL']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.CHARACTER_HEADSHOULDERS_BACKFILL,
  lane: JOB_TYPE_LANE.CHARACTER_HEADSHOULDERS_BACKFILL,
  maxAttempts: 3,
  merge: { key: p => p.characterId, absorbs: 'active' },
  serialKey: null,
  fields: { characterId: 'key' },
};
