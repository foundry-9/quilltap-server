/**
 * A document-store chunk's text is fixed for the life of its id.
 *
 * An indexer never edits a chunk: `docMountChunks.replaceForLink` drops a
 * link's chunks and inserts new rows under new ids. The embedding queue
 * relies on that. `enqueueEmbeddingGenerate` lets a job that is already
 * running stand for a second request to embed the same chunk
 * (`EMBEDDING_GENERATE_ABSORBS` in `lib/background-jobs/queue-service.ts`),
 * which is only right while the running job cannot have read an older text
 * than the request means. A writer that rewrote a chunk's `content` in place
 * would break it: the running job's vector would be refused as stale, the
 * request for the new text would have been absorbed, and the chunk would
 * wait without a vector for the next pass over its store.
 *
 * So nothing updates a chunk row through the repository except
 * `updateEmbedding`, and no raw SQL sets `content` on `doc_mount_chunks`.
 * To change a file's text in the index, replace its link's chunks.
 */

import { defineFence, hitAt } from '../../../helpers/fence'

const CHUNKS_REPOSITORY = 'lib/database/repositories/doc-mount-chunks.repository.ts'
const DOOR = "docMountChunks.replaceForLink, which writes a link's chunks under new ids"

const TREE = {
  roots: ['lib', 'server', 'scripts', 'migrations', 'plugins'],
  extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'],
  sees: [CHUNKS_REPOSITORY, 'lib/mount-index/orphan-store-reaper.ts'],
} as const

defineFence({
  ...TREE,
  name: 'a chunk row updated through the repository',
  door: DOOR,
  find: /docMountChunks\s*\.\s*(?:update|updateMany|upsert\w*)\s*\(/,
  catches: ['await repos.docMountChunks.update(id, { content })', 'await repos.docMountChunks.upsertByKey(row)'],
  passes: ['await repos.docMountChunks.updateEmbedding(id, vector)', "const byChunk = 'docMountChunks.update'"],
})

/** What follows the SET of every raw `UPDATE doc_mount_chunks`. */
const RAW_UPDATE = /UPDATE\s+["'`]?doc_mount_chunks["'`]?\s+SET\b([\s\S]{0,400})/gi

defineFence({
  ...TREE,
  name: "a chunk's content set in SQL",
  door: DOOR,
  // The columns it sets are what stands between its SET and its first WHERE.
  find: (file) => [...file.code.matchAll(RAW_UPDATE)]
    .filter((match) => /\bcontent\b/.test(match[1].split(/\bWHERE\b/i)[0]))
    .map((match) => hitAt(file, match.index, 120)),
  catches: ["db.prepare('UPDATE doc_mount_chunks SET content = ? WHERE id = ?')"],
  passes: [`db.prepare('UPDATE "doc_mount_chunks" SET embedding = NULL WHERE content = ?')`],
})

defineFence({
  name: 'a chunk row rewritten by its own repository with more than its vector',
  door: DOOR,
  roots: [CHUNKS_REPOSITORY],
  sees: [CHUNKS_REPOSITORY],
  find: /this\._update\((?!\s*\w+\s*,\s*\{\s*embedding,?\s*\}\s*(?:as\s[^)]*)?\))/,
  catches: ['await this._update(id, { content, embedding })', 'await this._update(id, patch)'],
  passes: ['const updated = await this._update(id, {\n  embedding,\n} as Partial<DocMountChunk>)'],
})
