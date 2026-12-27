/**
 * A document in a store is read, written, renamed, deleted or created only
 * through the document core (`lib/documents/core/`, Refactor 4.12 spec 2).
 * Its callers — the `doc_*` tool handlers, the operator's Document Mode layer
 * and the two Document Mode routes — never reach past it to the primitives
 * beneath, which is how the two copies of every job drifted (#133, #134).
 */

import { readSourceFiles, stripComments as code } from '../../../helpers/source-tree'

/** The core's callers: every file under these is held to the fence. */
const CALLER_DIRS = ['lib/tools/handlers/doc-edit']
const CALLER_FILES = ['lib/documents/operator-doc-actions.ts', 'lib/documents/operator-doc-http.ts']
/** `server/routes/v1/**\/documents*` — the Document Mode routes. */
const ROUTE_ROOT = 'server/routes/v1'

// Colocated tests are scanned too, as they always were; only `__tests__` folders are skipped.
const scan = (roots: string[]) =>
  readSourceFiles({ roots, includeTests: true, exclude: [/(^|\/)__tests__\//] })

const PRIMITIVES = [
  'readFileWithMtime',
  'writeFileWithMtimeCheck',
  'readDatabaseBlobText',
  'readDatabaseBlobAsDocument',
  'readDatabaseBlobForDocument',
  'moveDatabaseDocument',
  'moveDatabaseFile',
  'deleteDatabaseDocument',
  'reindexSingleFile',
]
const FORBIDDEN = [
  ...PRIMITIVES.map(name => new RegExp(`\\b${name}\\b`)),
  /\bfs\.writeFile\b/,
  /\bfs\.unlink\b/,
]

// Comments are stripped (`code`), so a docstring may name what it replaced.
function callerFiles() {
  return [
    ...scan([...CALLER_DIRS, ...CALLER_FILES]),
    ...scan([ROUTE_ROOT]).filter(
      ({ rel }) => /^documents/.test(rel.split('/').pop()!) || rel.split('/').includes('documents'),
    ),
  ]
}

describe('document core chokepoint', () => {
  it('finds the callers it fences', () => {
    const rels = callerFiles().map(({ rel }) => rel)
    expect(rels).toEqual(expect.arrayContaining([
      'lib/tools/handlers/doc-edit/text-handlers.ts',
      'lib/tools/handlers/doc-edit/file-management-handlers.ts',
      'lib/tools/handlers/doc-edit/document-ui-handlers.ts',
      'lib/tools/handlers/doc-edit/markdown-handlers.ts',
      'lib/documents/operator-doc-actions.ts',
      'server/routes/v1/documents/route.ts',
      'server/routes/v1/chats/[id]/actions/documents.ts',
    ]))
  })

  it('no caller reads, writes, moves, deletes or re-indexes a document past the core', () => {
    const offenders: string[] = []
    for (const { rel, text } of callerFiles()) {
      const body = code(text)
      for (const pattern of FORBIDDEN) {
        if (pattern.test(body)) offenders.push(`${rel}: ${pattern}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('the core itself never touches the filesystem; disk goes through the doc-edit backend', () => {
    const files = scan(['lib/documents/core'])
    expect(files.length).toBeGreaterThan(0)
    const offenders = files
      .filter(({ text }) => /from ['"](node:)?fs(\/promises)?['"]|require\(['"](node:)?fs/.test(code(text)))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })
})
