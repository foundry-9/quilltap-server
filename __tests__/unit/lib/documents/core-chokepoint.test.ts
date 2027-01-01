/**
 * A document in a store is read, written, renamed, deleted or created only
 * through the document core (`lib/documents/core/`, Refactor 4.12 spec 2).
 * Its callers — the `doc_*` tool handlers, the operator's Document Mode layer
 * and the two Document Mode routes — never reach past it to the primitives
 * beneath, which is how the two copies of every job drifted (#133, #134).
 */

import ts from 'typescript'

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

  /**
   * A listing or a search that catches a failure and does nothing says that nothing
   * is there (L191, L192). Caught without a name is no better: nobody can tell
   * "gone" from "could not be read".
   */
  const swallowedFailures = (rel: string, text: string): string[] => {
    const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
    const found: string[] = []
    const visit = (node: ts.Node): void => {
      const isEmptyCatch = ts.isCatchClause(node) && node.block.statements.length === 0
      const handler = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'catch'
        ? node.arguments[0] : undefined
      const ignoresItsError = handler !== undefined && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) && handler.parameters.length === 0
      if (isEmptyCatch || ignoresItsError) found.push(`${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`)
      ts.forEachChild(node, visit)
    }
    visit(source)
    return found
  }
  const WALKS = ['lib/tools/handlers/doc-edit/text-handlers.ts', 'lib/tools/handlers/doc-edit/unread-places.ts']

  it('a listing and a search swallow no failure', () => {
    const files = scan(WALKS)
    expect(files.map(({ rel }) => rel).sort()).toEqual(WALKS)
    expect(files.flatMap(({ rel, text }) => swallowedFailures(rel, text))).toEqual([])
    // A folder is read only through `entriesOf`, which says what it could not read.
    const readings = files.flatMap(({ text }) => code(text).match(/.{0,15}\breaddir\b/g) ?? [])
    expect(readings.length).toBeGreaterThan(0)
    expect(readings.filter((reading) => !reading.endsWith('entriesOf(fs.readdir'))).toEqual([])
  })

  it('and would see one that does', () => {
    const swallows = (text: string) => swallowedFailures('sample.ts', text)
    expect(swallows('try { await walk() } catch {\n  // Directory does not exist\n}')).toEqual(['sample.ts:1'])
    expect(swallows('try { await walk() } catch (error) {}')).toEqual(['sample.ts:1'])
    expect(swallows('const at = await place().catch(() => null)')).toEqual(['sample.ts:1'])
    expect(swallows('try { await walk() } catch (error) { look.note(at, error) }')).toEqual([])
    expect(swallows('await place().catch((error) => { throw error })')).toEqual([])
  })

  it('the core itself never touches the filesystem; disk goes through the doc-edit backend', () => {
    const files = scan(['lib/documents/core'])
    expect(files.length).toBeGreaterThan(0)
    const offenders = files
      .filter(({ text }) => /from ['"](node:)?fs(\/promises)?['"]|require\(['"](node:)?fs/.test(code(text)))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })

  /**
   * A blank that is written into afterwards stays behind when that write fails,
   * and holds the name (L197). A function counts with all that is written inside
   * it; `operator-doc-actions.ts` opens a blank for a person in one function and
   * saves what they type in another, which is no such thing.
   */
  const functionsThatFillABlank = (rel: string, text: string): string[] => {
    if (!/\b(?:ensureDocument|createDocument)\b/.test(text) || !/\bwriteDocument\b/.test(text)) return []
    const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
    const found: string[] = []
    /** What a name of this file was imported as: `ensureDocument as blank`. */
    const imported = new Map<string, string>()
    for (const statement of source.statements) {
      const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined
      if (!bindings || !ts.isNamedImports(bindings)) continue
      for (const { name, propertyName } of bindings.elements) if (propertyName) imported.set(name.text, propertyName.text)
    }
    const callsIn = (node: ts.Node, into: Set<string>): Set<string> => {
      if (ts.isCallExpression(node)) {
        const called = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText()
        const name = imported.get(called) ?? called
        const text = node.arguments[1]
        // `createDocument` with a blank is `ensureDocument`.
        into.add(name === 'createDocument' && text && ts.isStringLiteralLike(text) && text.text === '' ? 'ensureDocument' : name)
      }
      ts.forEachChild(node, (child) => { callsIn(child, into) })
      return into
    }
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) {
        const calls = callsIn(node, new Set())
        if (calls.has('ensureDocument') && calls.has('writeDocument')) {
          found.push(`${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`)
        }
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return found
  }

  it('nobody outside the core makes a blank and then writes into it: createDocument takes the text', () => {
    const files = readSourceFiles({ roots: ['lib', 'server', 'migrations', 'plugins', 'packages'], exclude: ['lib/documents/core'] })
    expect(files.map(({ rel }) => rel)).toEqual(expect.arrayContaining([
      'lib/history/store.ts', 'lib/pascal/file-effects.ts', 'server/routes/v1/brahma-console/[id]/route.ts',
    ]))
    expect(files.flatMap(({ rel, text }) => functionsThatFillABlank(rel, text))).toEqual([])
  })

  /**
   * One document has one row in a chat (L188): `openDocumentRow` moves a row the
   * chat has under another spelling, and takes only what `recordedPathOf` answers.
   */
  const ROW_DOOR = 'lib/documents/core/recorded-path.ts'
  const opensPastTheDoor = (text: string): string[] =>
    [/\.\s*openDocument\s*\(/, /\bas\s+(?:unknown\s+as\s+)?RecordedPath\b/].filter(pattern => pattern.test(code(text))).map(String)

  it('a document is opened in a chat through openDocumentRow, under the path recordedPathOf answers', () => {
    const files = readSourceFiles({ roots: ['lib', 'server', 'migrations', 'plugins', 'packages'] })
    expect(opensPastTheDoor(files.find(({ rel }) => rel === ROW_DOOR)!.text)).toHaveLength(2)
    expect(files.filter(({ rel, text }) => rel !== ROW_DOOR && opensPastTheDoor(text).length > 0).map(({ rel }) => rel)).toEqual([])
    const callers = files.filter(({ rel, text }) => rel !== ROW_DOOR && /\bopenDocumentRow\(/.test(code(text))).map(({ rel }) => rel)
    expect(callers.sort()).toEqual([
      'lib/tools/handlers/doc-edit/document-ui-handlers.ts',
      'server/routes/v1/chats/[id]/actions/documents.ts',
      'server/routes/v1/documents/route.ts',
    ])
  })

  it('and would see one that goes past it', () => {
    expect(opensPastTheDoor('await repos.chatDocuments.openDocument(chatId, { filePath })')).toHaveLength(1)
    expect(opensPastTheDoor('await chatDocuments\n  .openDocument(chatId, data)')).toHaveLength(1)
    expect(opensPastTheDoor('const filePath = input.path as RecordedPath')).toHaveLength(1)
    expect(opensPastTheDoor("const OPEN = 'chatDocuments.openDocument'; // .openDocument(")).toEqual([])
  })

  it('and would see one', () => {
    const fills = (text: string) => functionsThatFillABlank('sample.ts', text)
    expect(fills('async function make() {\n  const e = await ensureDocument(at)\n  if (e.created) await writeDocument(at, text, e.mtime)\n}')).toEqual(['sample.ts:1'])
    expect(fills('const make = async () => { await core.ensureDocument(at); await retry(() => core.writeDocument(at, text)) }')).toEqual(['sample.ts:1'])
    expect(fills("import { ensureDocument as blank, writeDocument as put } from '@/lib/documents/core'\nconst make = async () => { await blank(at); await put(at, text) }")).toEqual(['sample.ts:2'])
    expect(fills("const make = async () => { await createDocument(at, '', { announced: true }); await writeDocument(at, text) }")).toEqual(['sample.ts:1'])
    expect(fills('const save = async () => { if (!(await createDocument(at, text)).created) await writeDocument(at, text, mtime) }')).toEqual([])
    expect(fills('const open = () => ensureDocument(at)\nconst save = () => writeDocument(at, text)')).toEqual([])
    expect(fills('// not ensureDocument(at)\nconst save = () => writeDocument(at, text)')).toEqual([])
  })
})
