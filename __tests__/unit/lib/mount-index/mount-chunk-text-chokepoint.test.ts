/**
 * @jest-environment node
 *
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
 *
 * Shipped migrations (`migrations/scripts/`) are history and exempt: they run
 * at start-up, before any job.
 */

import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()

const CHUNKS_REPOSITORY = path.join('lib', 'database', 'repositories', 'doc-mount-chunks.repository.ts')

const SCANNED_ROOTS = ['lib', 'app', 'scripts', 'migrations', 'plugins']
const EXEMPT_DIRS = [path.join('migrations', 'scripts')]

/** A repository call that rewrites an existing chunk row. */
const REPOSITORY_UPDATE = /docMountChunks\s*\.\s*(?:update|updateMany|upsert\w*)\s*\(/
/** What follows the SET of every raw `UPDATE doc_mount_chunks`. */
const RAW_UPDATE = /UPDATE\s+["'`]?doc_mount_chunks["'`]?\s+SET\b([\s\S]{0,400})/gi

/** The columns a raw update sets: the text between its SET and its first WHERE. */
function setClause(afterSet: string): string {
  return afterSet.split(/\bWHERE\b/i)[0]
}

function walk(dir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    const rel = path.relative(ROOT, full)
    if (EXEMPT_DIRS.some(d => rel === d || rel.startsWith(d + path.sep))) continue
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) out.push(full)
  }
}

function sourceFiles(): string[] {
  const files: string[] = []
  for (const root of SCANNED_ROOTS) walk(path.join(ROOT, root), files)
  return files
}

describe('a document-store chunk\'s text never changes under its id', () => {
  const files = sourceFiles()

  it('scans the source tree', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(files).toContain(path.join(ROOT, CHUNKS_REPOSITORY))
  })

  it('no caller updates a chunk row through the repository', () => {
    const offenders = files
      .filter(file => REPOSITORY_UPDATE.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(ROOT, file))
    expect(offenders).toEqual([])
  })

  it('no raw SQL sets a chunk\'s content', () => {
    const offenders: string[] = []
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8')
      for (const match of text.matchAll(RAW_UPDATE)) {
        if (/\bcontent\b/.test(setClause(match[1]))) offenders.push(path.relative(ROOT, file))
      }
    }
    expect(offenders).toEqual([])
  })

  it('the patterns catch what they are for', () => {
    expect(REPOSITORY_UPDATE.test('await repos.docMountChunks.update(id, { content })')).toBe(true)
    expect(REPOSITORY_UPDATE.test('await repos.docMountChunks.updateEmbedding(id, vector)')).toBe(false)
    const afterSet = (sql: string) => [...sql.matchAll(RAW_UPDATE)].map(m => setClause(m[1]))
    expect(afterSet('UPDATE doc_mount_chunks SET content = ? WHERE id = ?').some(s => /\bcontent\b/.test(s))).toBe(true)
    expect(afterSet('UPDATE "doc_mount_chunks" SET embedding = NULL WHERE content = ?').some(s => /\bcontent\b/.test(s))).toBe(false)
  })

  it('the repository itself rewrites a row only to set its vector', () => {
    const text = fs.readFileSync(path.join(ROOT, CHUNKS_REPOSITORY), 'utf8')
    const patches = [...text.matchAll(/this\._update\(\s*\w+\s*,\s*\{([\s\S]*?)\}/g)].map(m => m[1].trim())
    expect(patches).toEqual(['embedding,'])
    // New chunks are new rows: a replace mints an id for each.
    expect(text).toMatch(/replaceForLink[\s\S]*?id: this\.generateId\(\)/)
  })
})
