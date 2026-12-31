/**
 * A function that queues an embedding job for a document chunk asks
 * `chunksToEmbed` which chunks may have one. Such a job cannot be written without
 * its entity type, so the fence looks for that, as a string or as a member of the
 * enum, and lets it through in a function that asks.
 *
 * It cannot see an entity type that arrives in a variable or a payload, nor a
 * function that asks and then queues the chunks it was told to leave out. The
 * job asks the rule itself (`askToEmbed`), and
 * `files-not-embedded.integration.test.ts` holds what is queued and sent.
 */

import { defineFence, enclosingFunction, hitAt, outermostFunction, type FenceFile, type Hit } from '../../helpers/fence'

const ENTITY_TYPE = /(['"`])MOUNT_CHUNK\1|\.MOUNT_CHUNK\b/g
const ASKS = /\bchunksToEmbed\s*\(/

function namedWithoutAsking(file: FenceFile): Hit[] {
  return [...file.code.matchAll(ENTITY_TYPE)]
    .filter((match) => !ASKS.test(outermostFunction(file, match.index)))
    .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) }))
}

defineFence({
  name: 'an embedding job for a document chunk whose file is not asked',
  door: '`enqueueEmbeddingJobsForMountPoint` (lib/mount-index/embedding-scheduler.ts), or `chunksToEmbed` (lib/mount-index/chunks-to-embed.ts) in the function that queues',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/embedding-scheduler.ts', 'lib/mount-index/reindex.ts', 'lib/background-jobs/handlers/embedding-reindex.ts'],
  find: namedWithoutAsking,
  allowed: {
    'lib/mount-index/embedding-scheduler.ts#enforceAndQueue': { matches: 1, reason: 'the pass over a store, which queues for the open links of `linksByEmbedding` only' },
    'lib/mount-index/embedding-scheduler.ts#settleChunks': { matches: 1, reason: 'reads the failures of the chunks' },
    'lib/mount-index/chunks-to-embed.ts#settleStatusOfDeclinedChunk': { matches: 1, reason: 'deletes a status row and queues nothing' },
    'lib/mount-index/chunks-to-embed.ts#dropVectorsOfClosedChunks': { matches: 1, reason: 'deletes status rows and queues nothing' },
    'lib/background-jobs/handlers/embedding-generate.ts': { matches: 6, reason: 'runs the job, and asks `askToEmbed` before it calls the provider' },
    'lib/background-jobs/job-lanes.ts#embeddingGenerateLane': { matches: 1, reason: 'names the lane of a job that somebody else writes' },
    'lib/characters/archive-service.ts#pruneVault': { matches: 1, reason: 'deletes the status rows of an archived vault' },
    'lib/schemas/embedding-job.types.ts': { matches: 1, reason: 'the list of the entity types' },
    'lib/schemas/job-payloads.ts': { matches: 1, reason: 'the shape of the job payload' },
  },
  catches: [
    `export async function embedAgain(ids: string[]) { for (const entityId of ids) await enqueueEmbeddingGenerate({ entityType: 'MOUNT_CHUNK', entityId, profileId }) }`,
    `export const row = (id: string) => newJobRow('EMBEDDING_GENERATE', { entityType: "MOUNT_CHUNK", entityId: id })`,
    `export const row = (id: string) => newJobRow('EMBEDDING_GENERATE', { entityType: EmbeddableEntityTypeEnum.enum.MOUNT_CHUNK, entityId: id })`,
  ],
  passes: [
    `export async function embedAgain(store: string, chunks: Chunk[]) { const { open } = await chunksToEmbed(store, chunks); await enqueueEmbeddingGenerateMany(open.map(({ id }) => ({ entityType: 'MOUNT_CHUNK', entityId: id, profileId }))) }`,
    `await enqueueEmbeddingGenerate({ entityType: 'MEMORY', entityId: id, profileId })`,
  ],
})
