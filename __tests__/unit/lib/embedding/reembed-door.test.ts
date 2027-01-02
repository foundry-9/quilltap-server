/**
 * A full re-embed is asked for through `lib/background-jobs/reembed-all.ts`,
 * which fits a Built-in vocabulary first (refactor 5.1, S6.P2, L102).
 */

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'a re-embed of everything queued without the door',
  door: '`queueFullReembed(profile)`, or `queueMismatchedReembed(profileId)` for the vectors of another size (lib/background-jobs/reembed-all.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/background-jobs/reembed-all.ts', 'lib/profiles/routes/descriptors.ts', 'lib/backup/restore/restore.ts'],
  find: [/\benqueueEmbeddingReindexAll\s*\(/, /\b(?:enqueue\w*|newJobRow)\s*\(\s*['"]EMBEDDING_REINDEX_ALL['"]/, /\btype:\s*['"]EMBEDDING_REINDEX_ALL['"]/],
  allowed: {
    'lib/background-jobs/reembed-all.ts': { matches: 2, reason: 'the door itself, one call for each of its two functions' },
    'lib/background-jobs/queue-service.ts': { matches: 3, reason: 'defines the function, and lists it for the jobs route, which refuses a profile that is not fitted' },
    'lib/background-jobs/handlers/embedding-refit.ts': { matches: 1, reason: 'the refit has just fitted the vocabulary, and its job commits both together' },
    'lib/startup/reconcile-embedding-dimensions.ts': { matches: 1, reason: 'asks for the vectors of another size only, and passes over a Built-in default' },
  },
  catches: [
    `await enqueueEmbeddingReindexAll({ profileId: profile.id })`,
    `await queue.enqueueEmbeddingReindexAll ({ profileId, scope: 'all' })`,
    `await enqueueOperatorJob('EMBEDDING_REINDEX_ALL', { profileId })`,
    `await repos.backgroundJobs.create({ type: 'EMBEDDING_REINDEX_ALL', payload })`,
  ],
  passes: [
    `await queueFullReembed(profile)`,
    `import { enqueueEmbeddingReindexAll } from './queue-service'`,
    `// enqueueEmbeddingReindexAll({ profileId })`,
    `await repos.backgroundJobs.findRecentByType('EMBEDDING_REINDEX_ALL', 10)`,
  ],
})
