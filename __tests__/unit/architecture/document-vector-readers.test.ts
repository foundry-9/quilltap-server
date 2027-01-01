/**
 * Whoever ranks the chunks of document stores by their vectors takes them through
 * `chunksToFind`, which leaves out the files that are closed to embedding. The
 * fence looks for the two ways to the vectors (the chunk cache, and the repository
 * read under it), for a comparison of vectors beside any other read of the chunks,
 * and for SQL that selects them, and lets a function through that asks.
 *
 * It cannot see vectors that arrive as an argument. What a search answers is held
 * by `closed-files-by-meaning.integration.test.ts`.
 */

import { defineFence, enclosingFunction, hitAt, outermostFunction, type FenceFile, type Hit } from '../../helpers/fence'

const READS_VECTORS = /\b(?:getChunksForMountPoints|findAllWithEmbeddingsByMountPointIds)\s*\(/g
const SELECTS_VECTORS = /\bSELECT\s+(?:(?:\w+\.)?\*|[^;`]{0,300}?\bembedding\b"?\s*(?:,[^;`]{0,300}?|AS\s+\w+\s*)?)\s*\bFROM\s+"?doc_mount_chunks\b/gi
const COMPARES = /\bcosineSimilarity\s*\(/g
const READS_CHUNKS = /\bdocMountChunks\b/
const ASKS = /\bchunksToFind\s*\(/

function readWithoutAsking(file: FenceFile): Hit[] {
  const matches = [
    ...file.code.matchAll(READS_VECTORS),
    ...file.code.matchAll(SELECTS_VECTORS),
    ...[...file.code.matchAll(COMPARES)].filter((match) => READS_CHUNKS.test(outermostFunction(file, match.index))),
  ]
  return matches
    .filter((match) => !ASKS.test(outermostFunction(file, match.index)))
    .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) }))
}

defineFence({
  name: 'vectors of document chunks read without asking whether their files may be found by meaning',
  door: '`searchDocumentChunks` (lib/mount-index/document-search.ts), or `chunksToFind` (lib/mount-index/chunks-to-embed.ts) in the function that reads them',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/document-search.ts', 'lib/mount-index/mount-chunk-cache.ts'],
  find: readWithoutAsking,
  allowed: {
    'lib/database/repositories/doc-mount-chunks.repository.ts#findAllWithEmbeddingsByMountPointIds': { matches: 1, reason: 'the read itself, which only the cache calls' },
    'lib/mount-index/mount-chunk-cache.ts#loadMountPoint': { matches: 1, reason: 'fills the cache and ranks nothing' },
    'lib/mount-index/mount-chunk-cache.ts#getChunksForMountPoints': { matches: 1, reason: 'the cache itself, which keeps every vector and whose reader asks' },
  },
  catches: [
    `export async function related(stores: string[], query: Float32Array) { return rank(query, await getChunksForMountPoints(stores)) }`,
    `export async function related(stores: string[]) { return repos.docMountChunks.findAllWithEmbeddingsByMountPointIds(stores) }`,
    `export async function related(store: string, query: Float32Array) { return (await repos.docMountChunks.findByMountPointId(store)).map((chunk) => cosineSimilarity(query, chunk.embedding)) }`,
    'export const rows = (db: Db) => db.prepare(`SELECT id, embedding FROM doc_mount_chunks WHERE mountPointId = ?`).all()',
  ],
  passes: [
    `export async function related(store: string, query: Float32Array) { return rank(query, await chunksToFind(store, await getChunksForMountPoints([store]))) }`,
    `export const close = (a: Memory, b: Memory) => cosineSimilarity(a.embedding, b.embedding)`,
    'export const count = (db: Db) => db.prepare(`SELECT COUNT(*) AS count FROM doc_mount_chunks WHERE embedding IS NOT NULL`).get()',
    'export const texts = (db: Db) => db.prepare(`SELECT id, content FROM doc_mount_chunks WHERE mountPointId = ?`).all()',
  ],
})
