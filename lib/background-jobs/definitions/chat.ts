/**
 * The jobs that keep a chat's own record: its title, summary, scene, danger
 * verdict and transcript, and the word that somebody has changed clothes.
 *
 * @module lib/background-jobs/definitions/chat
 */

import { JOB_PAYLOAD_SCHEMAS, type JobPayloads } from '@/lib/schemas/job-payloads';
import { JOB_TYPE_LANE } from '../job-lanes';
import { latestProfile, sameIds, type MergedJobDefinition } from './types';

/**
 * Multiple finalizer firings at the same interchange checkpoint
 * (multi-character turns, autonomous rooms re-firing every assistant turn)
 * are one request, so a running job takes it in: that one checks the
 * checkpoint and advances the chat's title cursor past it, and the next
 * checkpoint fires again. A waiting job takes the latest request's connection
 * profile and the higher of the two interchanges, which is where it leaves the
 * cursor.
 */
export const TITLE_UPDATE: MergedJobDefinition<JobPayloads['TITLE_UPDATE']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.TITLE_UPDATE,
  lane: JOB_TYPE_LANE.TITLE_UPDATE,
  maxAttempts: 3,
  merge: {
    key: p => p.chatId,
    scope: 'chatId',
    absorbs: 'active',
    combine: (incoming, waiting) =>
      incoming.connectionProfileId !== waiting.connectionProfileId || incoming.currentInterchange > waiting.currentInterchange
        ? { ...incoming, currentInterchange: Math.max(incoming.currentInterchange, waiting.currentInterchange) }
        : null,
    coversFailed: true,
  },
  serialKey: p => `TITLE_UPDATE:${p.chatId}`,
  fields: { chatId: 'key', connectionProfileId: 'replaced', currentInterchange: 'replaced' },
};

/**
 * Keyed on the chat and on whether the summary is regenerated whole, so a full
 * rebuild is never absorbed by an ordinary fold. The handler reads the chat
 * when it runs, and a running job does not take a request in: "Rebuild
 * summary" clears the summary before it enqueues, and a running job read the
 * chat before that.
 */
export const CONTEXT_SUMMARY: MergedJobDefinition<JobPayloads['CONTEXT_SUMMARY']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.CONTEXT_SUMMARY,
  lane: JOB_TYPE_LANE.CONTEXT_SUMMARY,
  maxAttempts: 3,
  merge: {
    key: p => `${p.chatId}|${p.forceRegenerate === true ? 'whole' : 'fold'}`,
    scope: 'chatId',
    absorbs: 'pending',
    combine: latestProfile,
    coversFailed: true,
  },
  serialKey: p => `CONTEXT_SUMMARY:${p.chatId}`,
  fields: { chatId: 'key', connectionProfileId: 'replaced', forceRegenerate: 'key' },
};

/** The classifier reads the chat when it runs, so a queued job covers the request and a running one does not. */
export const CHAT_DANGER_CLASSIFICATION: MergedJobDefinition<JobPayloads['CHAT_DANGER_CLASSIFICATION']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.CHAT_DANGER_CLASSIFICATION,
  lane: JOB_TYPE_LANE.CHAT_DANGER_CLASSIFICATION,
  maxAttempts: 3,
  merge: { key: p => p.chatId, scope: 'chatId', absorbs: 'pending', combine: latestProfile, coversFailed: true },
  serialKey: p => `CHAT_DANGER_CLASSIFICATION:${p.chatId}`,
  fields: { chatId: 'key', connectionProfileId: 'replaced' },
};

/**
 * The tracker reads the chat when it runs, so a queued job covers the request
 * and a running one does not. The cast and the connection profile it reads
 * from the payload: the latest win.
 */
export const SCENE_STATE_TRACKING: MergedJobDefinition<JobPayloads['SCENE_STATE_TRACKING']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.SCENE_STATE_TRACKING,
  lane: JOB_TYPE_LANE.SCENE_STATE_TRACKING,
  maxAttempts: 3,
  merge: {
    key: p => p.chatId,
    scope: 'chatId',
    absorbs: 'pending',
    combine: (incoming, waiting) =>
      incoming.connectionProfileId !== waiting.connectionProfileId || !sameIds(incoming.characterIds, waiting.characterIds)
        ? incoming
        : null,
    coversFailed: true,
  },
  serialKey: p => `SCENE_STATE_TRACKING:${p.chatId}`,
  fields: { chatId: 'key', characterIds: 'replaced', connectionProfileId: 'replaced' },
};

/**
 * The renderer reads the chat when it runs, so a queued job covers the request
 * and a running one does not. A request to embed every chunk (`fullReembed`)
 * makes a waiting plain render a full one; a plain request never makes a full
 * one plain.
 */
export const CONVERSATION_RENDER: MergedJobDefinition<JobPayloads['CONVERSATION_RENDER']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.CONVERSATION_RENDER,
  lane: JOB_TYPE_LANE.CONVERSATION_RENDER,
  maxAttempts: 3,
  merge: {
    key: p => p.chatId,
    scope: 'chatId',
    absorbs: 'pending',
    combine: (incoming, waiting) => (incoming.fullReembed === true && waiting.fullReembed !== true ? incoming : null),
    coversFailed: true,
  },
  serialKey: p => `CONVERSATION_RENDER:${p.chatId}`,
  fields: { chatId: 'key', fullReembed: 'replaced' },
};

/**
 * A job already claimed has snapshotted the equipped state and can't absorb
 * fresh changes; letting it would strand post-claim slot edits with no
 * follow-up announcement. One runs at a time, so the last word on an outfit is
 * the newest.
 */
export const WARDROBE_OUTFIT_ANNOUNCEMENT: MergedJobDefinition<JobPayloads['WARDROBE_OUTFIT_ANNOUNCEMENT']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.WARDROBE_OUTFIT_ANNOUNCEMENT,
  lane: JOB_TYPE_LANE.WARDROBE_OUTFIT_ANNOUNCEMENT,
  maxAttempts: 3,
  merge: { key: p => `${p.chatId}:${p.characterId}`, scope: 'chatId', absorbs: 'pending', coversFailed: true },
  serialKey: p => `WARDROBE_OUTFIT_ANNOUNCEMENT:${p.chatId}:${p.characterId}`,
  fields: { chatId: 'key', characterId: 'key' },
};
