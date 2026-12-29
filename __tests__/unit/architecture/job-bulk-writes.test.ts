/**
 * A job's writes land when it commits, after everything it read. One that names
 * no rows then also takes what was queued or embedded meanwhile, which the job
 * never saw and does not make again (refactor 5.1, S14.P30, L422).
 */

import { defineFence } from '../../helpers/fence'

defineFence({
  name: 'a sweep over the queue or the embeddings outside its door',
  door: '`lib/background-jobs/superseded-embeddings.ts`, which bounds each by the job\'s date or the rows it read',
  roots: ['lib', 'server'],
  exclude: ['lib/database/'],
  sees: ['lib/background-jobs/handlers/embedding-reindex.ts', 'lib/background-jobs/superseded-embeddings.ts'],
  find: /\.(?:deleteByTypesAndStatuses|markAllPendingByProfileId|clearAllEmbeddings|clearEmbeddings|clearEmbeddingsForDocs)\s*\(/,
  allowed: {
    'lib/background-jobs/superseded-embeddings.ts': { matches: 8, reason: 'the door itself: each is bounded there' },
    'lib/background-jobs/regenerate-all-sweep.ts': { matches: 1, reason: 'the server, for a route: it lands at once, before the fresh sweep is queued' },
    'lib/embedding/embedding-service.ts': { matches: 1, reason: 'the server, for a route: it lands at once, before the re-embedding is queued' },
  },
  catches: [
    `await repos.backgroundJobs.deleteByTypesAndStatuses(['EMBEDDING_GENERATE'], UNFINISHED, { olderThan: job.createdAt })`,
    `await repos.embeddingStatus.markAllPendingByProfileId(profileId)`,
    `await repos.helpDocs.clearEmbeddings(ids)`,
  ],
  passes: [`await clearSupersededEmbeddings(job, profileId)`, `await repos.embeddingStatus.markAsEmbedded('MEMORY', id, profileId)`],
})

defineFence({
  name: 'a write of a job handler that names a condition and no rows',
  door: 'the ids of the rows the job read, or a bound by the job\'s own date in a module like `lib/background-jobs/superseded-embeddings.ts`',
  roots: ['lib/background-jobs/handlers'],
  sees: ['lib/background-jobs/handlers/embedding-reindex.ts', 'lib/background-jobs/handlers/memory-regenerate-chat.ts'],
  // `deleteByIdsForChat` names its rows.
  find: /\.(?:delete|clear|mark|update|reset|cancel|remove|set)(?!ByIds)\w*?(?:All|(?:By|For)(?:Types|Status|Profile|Chat|Character|Project|Mount|User|Payload)|OlderThan)\w*\s*\(/,
  allowed: {
    'lib/background-jobs/handlers/memory-regenerate-chat.ts':
      { matches: 1, reason: 'the reading places of one chat, whose lines the jobs queued beside it all read again' },
  },
  catches: [
    `await repos.memories.deleteByCharacterId(id)`,
    `await repos.helpDocs.clearAllEmbeddings()`,
    `await repos.embeddingStatus.markAllPendingByProfileId(id)`,
  ],
  passes: [
    `await repos.conversationChunks.deleteByIdsForChat(chatId, ids)`,
    `await repos.embeddingStatus.deleteByEntityIds('MEMORY', ids)`,
  ],
})
