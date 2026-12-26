/**
 * The document tools' own words name only tools a model is offered (#1124).
 *
 * `doc_move_file` told a character to use `doc_move_folder`, and
 * `doc_copy_file` pointed to "the blob family of tools". The executor can run
 * those, but `buildTools` puts them on no tool list, so the call the text asked
 * for was refused. This reads the text the document tool handlers, and the
 * document code whose refusals they pass on, can answer with. A tool's own
 * handler may name it: `doc_write_blob` can only be talking to its caller.
 *
 * Nor do they name a tool that deletes, outside its own handler (#1133). An
 * autonomous room withholds those by default, and a user can switch one off, so
 * "then remove the folder with `doc_delete_folder`" may ask for a call that is
 * refused.
 */

import ts from 'typescript'
import { BUILT_IN_TOOL_EFFECTS } from '@/lib/tools/effects'
import { BUILT_IN_TOOL_PICKER } from '@/lib/tools/tool-picker'
import { readSourceFiles } from '../../../../helpers/source-tree'

const HANDLERS = 'lib/tools/handlers/doc-edit-handler.ts'
const ROOTS = [HANDLERS, 'lib/tools/handlers/doc-edit', 'lib/doc-edit', 'lib/documents']

const unlisted = new Set(
  Object.keys(BUILT_IN_TOOL_PICKER).filter((name) => name.startsWith('doc_') && !BUILT_IN_TOOL_PICKER[name].listed),
)

/** Tools a turn may withhold because they delete. */
const destroying = new Set(
  Object.keys(BUILT_IN_TOOL_EFFECTS).filter((name) => name.startsWith('doc_') && BUILT_IN_TOOL_EFFECTS[name] === 'destroy'),
)

const LOGGER = /(?:^|\.)(?:\w*[lL]ogger|log)\.(?:debug|info|warn|error)$/

/** What a string in the source says that a model should not be told. */
function badAdvice(text: string, own?: string): string[] {
  const names = (text.match(/\bdoc_[a-z_]*[a-z]\b/g) ?? [])
    .filter((name) => name !== own && (unlisted.has(name) || destroying.has(name)))
  return /blob family/i.test(text) ? [...names, 'blob family'] : names
}

/** The handler of each unlisted or deleting tool, with the tool's name, read from the dispatch table. */
function handlersOfUnofferedTools(table: string): Map<string, string> {
  const rows = [...table.matchAll(/^\s*(doc_\w+): defineDocEditTool\(\w+, (\w+)\)/gm)]
  return new Map(rows.filter(([, name]) => unlisted.has(name) || destroying.has(name)).map(([, name, handler]) => [handler, name]))
}

/**
 * `line: name` for each unlisted or deleting tool named in a string outside a
 * log line. The handler of an unlisted tool is not read at all; that of a
 * deleting tool may name its own.
 */
function scan(rel: string, text: string, ownHandlers: ReadonlyMap<string, string>): string[] {
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node, own?: string): void => {
    if (ts.isImportDeclaration(node)) return
    if (ts.isFunctionDeclaration(node) && node.name) own = ownHandlers.get(node.name.text) ?? own
    if (own && unlisted.has(own)) return
    if (ts.isCallExpression(node) && LOGGER.test(node.expression.getText(source))) return
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      for (const name of badAdvice(node.text, own)) found.push(`${rel}:${line}: ${name}`)
    }
    ts.forEachChild(node, (child) => visit(child, own))
  }
  visit(source)
  return found
}

describe('the text of the document tools', () => {
  const files = readSourceFiles({ roots: ROOTS })
  const table = files.find((file) => file.rel === HANDLERS)?.text ?? ''
  const ownHandlers = handlersOfUnofferedTools(table)

  it('names no doc_* tool that no surface offers, and none a turn may withhold because it deletes', () => {
    expect(files.flatMap((file) => scan(file.rel, file.text, ownHandlers))).toEqual([])
  })

  it('is read from the files that hold it', () => {
    const read = files.map((file) => file.rel)
    expect(read).toContain('lib/tools/handlers/doc-edit/file-management-handlers.ts')
    expect(read).toContain('lib/tools/handlers/doc-edit/text-handlers.ts')
    expect(unlisted.size).toBeGreaterThan(0)
    expect([...destroying]).toEqual(expect.arrayContaining(['doc_delete_file', 'doc_delete_folder']))
    // Every such tool has its handler found, so none is excused by a miss.
    expect(ownHandlers.size).toBe(new Set([...unlisted, ...destroying]).size)
  })

  it('would be caught in a string or a template, and not in a log line or its own handler', () => {
    const planted = [
      "function handleMoveFile() { return { error: `Not a file: ${p}. Use doc_move_folder to move folders.` } }",
      "function handleCopyFile() { return { error: 'Use the blob family of tools.' } }",
      "function handleDeleteFile() { logger.debug('doc_move_folder refused'); return { error: 'Use doc_delete_folder, not doc_delete_file.' } }",
      "function handleMoveFolder() { return { error: 'doc_move_folder needs a path.' } }",
    ].join('\n')
    expect(scan('planted.ts', planted, new Map([['handleMoveFolder', 'doc_move_folder'], ['handleDeleteFile', 'doc_delete_file']]))).toEqual([
      'planted.ts:1: doc_move_folder',
      'planted.ts:2: blob family',
      'planted.ts:3: doc_delete_folder',
    ])
  })
})
