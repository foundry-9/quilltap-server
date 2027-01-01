/**
 * The document tools' own words name another tool only where the turn's offer is
 * asked (#1124, #1133, S10.P9).
 *
 * `doc_move_file` told a character to use `doc_move_folder`, which is on no
 * tool list; `doc_open_document` and the path resolver said to use
 * `doc_list_files` where the research kit had replaced it or a user had switched
 * it off. The call the text asked for was then refused. So the name of any other
 * tool goes through `toolHint` or `firstToolHint` (`lib/tools/tool-hint.ts`), or
 * is the `advice` of a `PathResolutionError`, and each such sentence names only
 * the tool whose offer is asked.
 *
 * This reads the text the document tool handlers, and the document code whose
 * refusals they pass on, can answer with. A tool's own handler may name it:
 * `doc_write_blob` can only be talking to its caller. Nobody may point to a
 * `doc_*` tool that no surface offers, in a hint either: it would never be said.
 */

import ts from 'typescript'
import { BUILT_IN_TOOL_EFFECTS } from '@/lib/tools/effects'
import { BUILT_IN_TOOL_PICKER } from '@/lib/tools/tool-picker'
import { readSourceFiles } from '../../../../helpers/source-tree'

const HANDLERS = 'lib/tools/handlers/doc-edit-handler.ts'
const CUSTOM_TOOL_HANDLER = 'lib/tools/handlers/edit-custom-tool-handler.ts'
const ROOTS = [HANDLERS, CUSTOM_TOOL_HANDLER, 'lib/tools/handlers/doc-edit', 'lib/doc-edit', 'lib/documents']

/** A function that is the body of one tool's handler, and is not in the dispatch table. */
const INNER_HANDLERS: ReadonlyArray<readonly [string, string]> = [['showImage', 'show_image']]
/** A file that belongs to one tool. */
const OWN_FILES: ReadonlyMap<string, string> = new Map([[CUSTOM_TOOL_HANDLER, 'edit_custom_tool']])

const toolNames = new Set(Object.keys(BUILT_IN_TOOL_EFFECTS))
const unlisted = new Set(
  Object.keys(BUILT_IN_TOOL_PICKER).filter((name) => name.startsWith('doc_') && !BUILT_IN_TOOL_PICKER[name].listed),
)

const LOGGER = /(?:^|\.)(?:\w*[lL]ogger|log)\.(?:debug|info|warn|error)$/

/**
 * The tools a text names, and "the blob family". A name that is also a plain word
 * (`search`, `state`) counts in backticks only.
 */
function toolsNamedIn(text: string): string[] {
  const names = [
    ...(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []),
    ...[...text.matchAll(/`([a-z]+)`/g)].map(([, word]) => word),
  ].filter((name) => toolNames.has(name))
  return /blob family/i.test(text) ? [...names, 'blob family'] : names
}

/** Handler function → the tool it runs, read from the dispatch table. */
function handlersOfTools(table: string): Map<string, string> {
  const rows = [...table.matchAll(/^\s*(\w+): defineDocEditTool\(\w+, (\w+)\)/gm)]
  return new Map([...rows.map(([, name, handler]) => [handler, name] as const), ...INNER_HANDLERS])
}

const literalText = (node: ts.Node | undefined) => (node && ts.isStringLiteralLike(node) ? node.text : undefined)

/**
 * The tool whose offer is asked before the text at this node is said: the name
 * beside it in a `toolHint` call, in a pair of `firstToolHint`, or in the `advice`
 * of a `new PathResolutionError`.
 */
function toolAskedFor(node: ts.Node): string | undefined {
  const { parent } = node
  if (!parent) return undefined
  if (ts.isCallExpression(parent) && parent.expression.getText() === 'toolHint' && parent.arguments[2] === node) {
    return literalText(parent.arguments[1])
  }
  if (ts.isArrayLiteralExpression(parent) && parent.elements[1] === node
    && ts.isArrayLiteralExpression(parent.parent) && ts.isCallExpression(parent.parent.parent)
    && parent.parent.parent.expression.getText() === 'firstToolHint') {
    return literalText(parent.elements[0])
  }
  if (ts.isPropertyAssignment(parent) && parent.name.getText() === 'sentence'
    && ts.isArrayLiteralExpression(parent.parent.parent) && ts.isNewExpression(parent.parent.parent.parent)
    && parent.parent.parent.parent.expression.getText() === 'PathResolutionError') {
    const tool = parent.parent.properties.find((property) => property.name?.getText() === 'tool')
    return tool && ts.isPropertyAssignment(tool) ? literalText(tool.initializer) : undefined
  }
  return undefined
}

/** A bare tool name handed to a function or a field (`noteFileText(links, 'show_image')`) is not text. */
function isBareName(node: ts.Node, text: string): boolean {
  return toolNames.has(text) && !ts.isBinaryExpression(node.parent) && !ts.isTemplateSpan(node.parent)
}

/** `line: name` for each tool that a string outside a log line names and may not. */
function scan(rel: string, text: string, ownHandlers: ReadonlyMap<string, string>): string[] {
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node, own?: string, asked?: string): void => {
    if (ts.isImportDeclaration(node)) return
    if (ts.isFunctionDeclaration(node) && node.name) own = ownHandlers.get(node.name.text) ?? own
    if (ts.isCallExpression(node) && LOGGER.test(node.expression.getText(source))) return
    asked = toolAskedFor(node) ?? asked
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      if (!isBareName(node, node.text)) {
        for (const name of toolsNamedIn(node.text)) {
          if (name !== own && (name !== asked || unlisted.has(name))) found.push(`${rel}:${line}: ${name}`)
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, own, asked))
  }
  visit(source, OWN_FILES.get(rel))
  return found
}

describe('the text of the document tools', () => {
  const files = readSourceFiles({ roots: ROOTS })
  const table = files.find((file) => file.rel === HANDLERS)?.text ?? ''
  const ownHandlers = handlersOfTools(table)

  it('names another tool only where the offer is asked, and never one that no surface offers', () => {
    expect(files.flatMap((file) => scan(file.rel, file.text, ownHandlers))).toEqual([])
  })

  it('is read from the files that hold it', () => {
    const read = files.map((file) => file.rel)
    expect(read).toEqual(expect.arrayContaining([
      CUSTOM_TOOL_HANDLER,
      'lib/tools/handlers/doc-edit/file-management-handlers.ts',
      'lib/tools/handlers/doc-edit/text-handlers.ts',
      'lib/doc-edit/path-resolver.ts',
    ]))
    expect(unlisted.size).toBeGreaterThan(0)
    // Every tool of the table has its handler found, and each inner one is still there.
    expect(ownHandlers.size).toBe([...table.matchAll(/\bdefineDocEditTool\(\w+,/g)].length + INNER_HANDLERS.length)
    const all = files.map((file) => file.text).join('\n')
    for (const [name] of INNER_HANDLERS) expect(all).toMatch(new RegExp(`function ${name}\\(`))
  })

  const own = new Map([['handleMoveFolder', 'doc_move_folder'], ['handleDeleteFile', 'doc_delete_file']])
  const planted = (...lines: string[]) => scan('planted.ts', lines.join('\n'), own).map((hit) => hit.replace('planted.ts:', ''))

  it('would be caught in a string, a template or a sum, and not in a log line or its own handler', () => {
    expect(planted(
      "function handleMoveFile() { return { error: `Not a file: ${p}. Use doc_move_folder to move folders.` } }",
      "function handleCopyFile() { return { error: 'Use the blob family of tools.' } }",
      "function handleDeleteFile() { logger.debug('doc_move_folder refused'); return { error: 'Use doc_list_files, not doc_delete_file.' } }",
      "function handleMoveFolder() { return { error: 'doc_move_folder needs a path.' } }",
      "const tail = 'Use ' + 'doc_list_files'",
      "const word = 'Look with `search`, in search of it.'",
      "noteFileText(links, 'show_image')",
    )).toEqual(['1: doc_move_folder', '2: blob family', '3: doc_list_files', '5: doc_list_files', '6: search'])
  })

  it('passes in a hint or an advice for that tool, and is caught there for another', () => {
    expect(planted(
      "toolHint(offer, 'doc_list_files', ' Use doc_list_files.')",
      "toolHint(offer, 'doc_list_files', ' Use doc_list_files or keep_image.')",
      "firstToolHint(offer, [['doc_list_files', ' Use doc_list_files.'], ['list_documents', ' Use doc_list_files.']])",
      "new PathResolutionError('No.', 'NOT_FOUND', false, [{ tool: 'doc_list_files', sentence: 'Use doc_list_files.' }])",
      "new PathResolutionError('Use doc_list_files.', 'NOT_FOUND')",
      "const loose = { tool: 'doc_list_files', sentence: 'Use doc_list_files.' }",
      "toolHint(offer, 'doc_move_folder', ' Use doc_move_folder.')",
      "toolHint(offer, 'doc_list_files', `See ${where} with keep_image.`)",
    )).toEqual(['2: keep_image', '3: doc_list_files', '5: doc_list_files', '6: doc_list_files', '7: doc_move_folder', '8: keep_image'])
  })
})
