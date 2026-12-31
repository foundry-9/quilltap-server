/**
 * The jobs that make vectors and the vocabulary some of them are made from.
 *
 * @module lib/background-jobs/definitions/embedding
 */

import { JOB_PAYLOAD_SCHEMAS, type JobPayloads } from '@/lib/schemas/job-payloads';
import { JOB_TYPE_LANE } from '../job-lanes';
import type { JobAbsorbs, MergedJobDefinition, UnmergedJobDefinition } from './types';

/**
 * Which jobs take in a request to embed an entity, by the entity's type. The
 * record is total, so a new entity type has to state its rule.
 *
 * - `'pending'` where the entity's text is rewritten in place (a memory, a
 *   conversation chunk, a help doc): a running job may have read the text
 *   before the change that prompted the request. Its write is conditional on
 *   that text still being current, so the two cannot leave a stale vector
 *   behind.
 * - `'active'` for a document-store chunk, whose text is fixed for the life
 *   of its id: an indexer replaces a link's chunks with new rows
 *   (`docMountChunks.replaceForLink`) and nothing rewrites one in place
 *   (`mount-chunk-text-chokepoint.test.ts`). A running job for the id
 *   has the very text the request names, so a second job would only call the
 *   provider again for the same vector. The exception is a running job that has
 *   found that the chunk may not have a vector (`askToEmbed`): it takes in a
 *   request made as the file or its store opens, and the next pass over the
 *   store, at the latest the daily one, asks again. Every pass over a store
 *   asks for every chunk still without a vector, and a job is claimed within
 *   a millisecond of being queued, so with `'pending'` two writes to one
 *   store a few milliseconds apart embedded each new chunk twice.
 */
export const EMBEDDING_GENERATE_ABSORBS: Record<JobPayloads['EMBEDDING_GENERATE']['entityType'], JobAbsorbs> = {
  MEMORY: 'pending',
  CONVERSATION_CHUNK: 'pending',
  HELP_DOC: 'pending',
  MOUNT_CHUNK: 'active',
};

/**
 * A job whose profile needs an API key and has none (#648) is written HELD
 * until a key is saved; only a job already held for the entity takes such a
 * request in (`enqueueEmbeddingGenerate`).
 */
export const EMBEDDING_GENERATE: MergedJobDefinition<JobPayloads['EMBEDDING_GENERATE']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.EMBEDDING_GENERATE,
  lane: JOB_TYPE_LANE.EMBEDDING_GENERATE,
  maxAttempts: 3,
  merge: { key: p => p.entityId, scope: 'entityId', absorbs: p => EMBEDDING_GENERATE_ABSORBS[p.entityType] },
  serialKey: null,
  fields: {
    entityType: { kept: 'An id belongs to one entity, of one type.' },
    entityId: 'key',
    characterId: { kept: 'The handler reads the memory, which says whose it is.' },
    profileId: {
      kept: 'A change of provider, model or default profile is followed by a full reindex, which removes every '
        + 'embedding job. The reindex, that of the start-up width reconcile included, inserts its jobs without this rule.',
    },
    chatId: { kept: 'For the log. The handler reads the chunk, which says which chat it is of.' },
  },
};

export const EMBEDDING_REFIT: UnmergedJobDefinition<JobPayloads['EMBEDDING_REFIT']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.EMBEDDING_REFIT,
  lane: JOB_TYPE_LANE.EMBEDDING_REFIT,
  maxAttempts: 3,
  merge: {
    neverMerged: 'The automatic refit looks for one in hand before it asks (`refitInHand`). '
      + 'One asked for by hand is wanted for the texts as they are now.',
  },
  serialKey: null,
};

export const EMBEDDING_REINDEX_ALL: UnmergedJobDefinition<JobPayloads['EMBEDDING_REINDEX_ALL']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.EMBEDDING_REINDEX_ALL,
  lane: JOB_TYPE_LANE.EMBEDDING_REINDEX_ALL,
  maxAttempts: 3,
  merge: { neverMerged: 'A full one starts over: when it runs, it deletes the unfinished ones that are older than itself. '
    + 'One for vectors of the wrong width queues only those that still have it.' },
  serialKey: null,
};

export const EMBEDDING_REAPPLY_PROFILE: UnmergedJobDefinition<JobPayloads['EMBEDDING_REAPPLY_PROFILE']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.EMBEDDING_REAPPLY_PROFILE,
  lane: JOB_TYPE_LANE.EMBEDDING_REAPPLY_PROFILE,
  maxAttempts: 3,
  merge: { neverMerged: 'Each follows a change to the profile. It calls no provider, and a second run finds the vectors as they should be.' },
  serialKey: null,
};
