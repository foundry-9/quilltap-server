/**
 * Backslash escapes, kept through the rich editor.
 *
 * Lexical reads `\*` as a plain `*` and forgets that it was escaped, and what
 * it escapes itself on the way out is stripped again (see
 * `stripMarkdownEscapes` in `./markdown-bridge`), so one letter typed anywhere
 * in a document would take the backslash off every escape in it: `1\.` becomes
 * a list item, `\#` a heading, `\*` the start of emphasis.
 *
 * So an escape is remembered. {@link encodeMarkdownEscapes} writes each one as
 * a placeholder before Lexical reads the Markdown, and
 * {@link $restoreMarkdownEscapes} then gives the character a text node of its
 * own that carries {@link escapeState}. On export {@link $readWithEscapes} puts
 * the placeholders back over a copy of the tree, and
 * {@link decodeMarkdownEscapes} writes them as escapes once the stripping is
 * done. The person sees and edits the plain character throughout.
 *
 * Code and table cells hold their Markdown as written, backslashes and all
 * (`./table-transformer` does not parse a cell), so there it is only the
 * stripping they are shielded from.
 *
 * @module lib/editor/lexical/markdown-escapes
 */

import { $isCodeNode } from '@lexical/code'
import { $isLinkNode } from '@lexical/link'
import { $isTableCellNode } from '@lexical/table'
import {
  $cloneWithProperties,
  $createTextNode,
  $getRoot,
  $getState,
  $isElementNode,
  $isTabNode,
  $isTextNode,
  $setState,
  createState,
  INTERNAL_getActiveEditorState,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
  type TextNode,
} from 'lexical'

/** Private-use characters stand for the ASCII ones: `\*` is `EDGE`, `BASE + '*'`, `EDGE`. */
const BASE = 0xe500

/**
 * Either end of a placeholder. A punctuation mark, as the backslash it stands
 * for is, so that emphasis beside it opens and closes as it would beside the
 * escape. It means nothing in Markdown.
 */
const EDGE = '\u2E17'

/** A backslash in code or a table cell, which is text and escapes nothing here. */
const RAW_BACKSLASH = '\uE4FF'

/** The source of a pattern for any placeholder. */
export const ANY_ESCAPE_PLACEHOLDER = '\\u2E17[\\uE521-\\uE57E]\\u2E17'

const PLACEHOLDER = /\u2E17([\uE521-\uE57E])\u2E17/g

/** What a backslash escapes: ASCII punctuation. */
const ESCAPE = /\\([!-/:-@[-`{-~])/

/** The placeholder for an escaped `character`, which is one ASCII punctuation mark. */
export function escapePlaceholder(character: string): string {
  return `${EDGE}${String.fromCharCode(BASE + character.charCodeAt(0))}${EDGE}`
}

function placeholderCharacter(privateUse: string): string {
  return String.fromCharCode(privateUse.charCodeAt(0) - BASE)
}

/** `text` with each placeholder written back as the escape it stands for. */
export function placeholdersToEscapes(text: string): string {
  return text.replace(PLACEHOLDER, (_match, privateUse: string) => `\\${placeholderCharacter(privateUse)}`)
}

/** `text` with each placeholder written as the bare character. */
function placeholdersToCharacters(text: string): string {
  return text.replace(PLACEHOLDER, (_match, privateUse: string) => placeholderCharacter(privateUse))
}

/**
 * Write each backslash escape of `markdown` as a placeholder. A code span is
 * left as it is: a backslash in one is text, and the backtick after it may be
 * the one that closes the span.
 */
export function encodeMarkdownEscapes(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => {
      if (!line.includes('\\')) return line
      let out = ''
      for (let i = 0; i < line.length; ) {
        if (line[i] === '\\' && ESCAPE.test(line.slice(i, i + 2))) {
          out += escapePlaceholder(line[i + 1])
          i += 2
          continue
        }
        if (line[i] !== '`') {
          out += line[i++]
          continue
        }
        const fence = /^`+/.exec(line.slice(i))![0]
        const end = closingFence(line, i + fence.length, fence.length)
        out += line.slice(i, end)
        i = end
      }
      return out
    })
    .join('\n')
}

/**
 * `markdown` as Lexical should read it for comparison: as it is, but for an
 * escaped backslash that ends a quote's line, which Lexical takes for a hard
 * break and is given as in `encoded`.
 */
export function referenceMarkdown(markdown: string, encoded: string): string {
  const escapedBackslash = escapePlaceholder('\\')
  const encodedLines = encoded.split('\n')
  return markdown
    .split('\n')
    .map((line, i) =>
      /^ {0,3}>/.test(line) && encodedLines[i].endsWith(escapedBackslash) ? line.slice(0, -2) + escapedBackslash : line,
    )
    .join('\n')
}

/** Where the code span opened by a run of `length` backticks ends, or `from` when nothing closes it. */
function closingFence(line: string, from: number, length: number): number {
  for (const run of line.slice(from).matchAll(/`+/g)) {
    if (run[0].length === length) return from + run.index + length
  }
  return from
}

/**
 * On the text node of an escaped character: the character, and one digit that
 * alternates along the document, so that two escapes side by side are not
 * merged into one node (`\*\*` is two escapes).
 */
const escapeState = createState('mdEscape', {
  parse: (value) => (typeof value === 'string' ? value : ''),
})

/** Whether text here is written out as it stands rather than as Markdown text. */
function $isVerbatim(node: TextNode): boolean {
  if (node.hasFormat('code')) return true
  for (let parent = node.getParent(); parent !== null; parent = parent.getParent()) {
    if ($isCodeNode(parent) || $isTableCellNode(parent)) return true
  }
  return false
}

function $eachNode(parent: ElementNode, visit: (node: LexicalNode) => void): void {
  for (const child of parent.getChildren()) {
    visit(child)
    if ($isElementNode(child)) $eachNode(child, visit)
  }
}

/**
 * What a tree says, for telling two imports apart: adjacent text of one format
 * is one text, and a placeholder is its character.
 */
export function $treeSignature(parent: ElementNode = $getRoot()): string {
  const parts: string[] = []
  let openText: string | null = null
  for (const child of parent.getChildren()) {
    if ($isTextNode(child) && !$isTabNode(child)) {
      const kind = `${child.getType()}:${child.getFormat()}:`
      const text = JSON.stringify(placeholdersToCharacters(child.getTextContent())).slice(1, -1)
      if (openText === kind) parts[parts.length - 1] += text
      else parts.push(kind + text)
      openText = kind
      continue
    }
    openText = null
    const own: Record<string, unknown> = { ...child.exportJSON() }
    delete own.children
    parts.push(JSON.stringify(own) + ($isElementNode(child) ? $treeSignature(child) : ''))
  }
  return `[${parts.join(',')}]`
}

/**
 * After an import of encoded Markdown, put back every placeholder that did not
 * land in Markdown text: code, table cells, and a link's address and title.
 */
export function $restoreVerbatimEscapes(): void {
  $eachNode($getRoot(), (node) => {
    if ($isTextNode(node)) {
      const text = node.getTextContent()
      if (text.includes(EDGE) && $isVerbatim(node)) node.setTextContent(placeholdersToEscapes(text))
    } else if ($isLinkNode(node)) {
      if (node.getURL().includes(EDGE)) node.setURL(placeholdersToCharacters(node.getURL()))
      const title = node.getTitle()
      if (title?.includes(EDGE)) node.setTitle(placeholdersToCharacters(title))
    } else if ($isCodeNode(node)) {
      const language = node.getLanguage()
      if (language?.includes(EDGE)) node.setLanguage(placeholdersToEscapes(language))
    }
  })
}

/** Turn the placeholders left in the text into characters that carry {@link escapeState}. */
export function $restoreMarkdownEscapes(): void {
  const texts: TextNode[] = []
  $eachNode($getRoot(), (node) => {
    if ($isTextNode(node) && node.getTextContent().includes(EDGE)) texts.push(node)
  })
  let ordinal = 0
  for (const node of texts) {
    const pieces: TextNode[] = []
    const push = (text: string): TextNode => {
      const piece = $createTextNode(text).setFormat(node.getFormat()).setStyle(node.getStyle())
      pieces.push(piece)
      return piece
    }
    const text = node.getTextContent()
    let from = 0
    for (const match of text.matchAll(PLACEHOLDER)) {
      if (match.index > from) push(text.slice(from, match.index))
      const character = placeholderCharacter(match[1])
      $setState(push(character), escapeState, `${character}${ordinal}`)
      ordinal = 1 - ordinal
      from = match.index + match[0].length
    }
    if (pieces.length === 0) continue
    if (from < text.length) push(text.slice(from))
    node.getParentOrThrow().splice(node.getIndexWithinParent(), 1, pieces)
  }
}

/**
 * The text an export must see for `node`, or null when it is the node's own.
 * Text typed beside an escaped character joins its node; the first of that
 * character is the escaped one, and with it deleted there is no escape left.
 */
function $textWithEscapes(node: TextNode): string | null {
  const text = node.getTextContent()
  if ($isVerbatim(node)) {
    return text.includes('\\') ? text.replaceAll('\\', RAW_BACKSLASH) : null
  }
  const escaped = $getState(node, escapeState)[0]
  const at = escaped ? text.indexOf(escaped) : -1
  return at === -1 ? null : text.slice(0, at) + escapePlaceholder(escaped) + text.slice(at + 1)
}

/**
 * Run `read` over the document with every remembered escape standing in its
 * text as a placeholder. The document itself is not touched: the texts that
 * differ are swapped in a copy of the editor state. Its result needs
 * {@link decodeMarkdownEscapes}.
 */
export function $readWithEscapes(editor: LexicalEditor, read: () => string): string {
  const current = INTERNAL_getActiveEditorState()
  if (current === null) return read()
  const swapped = new Map<NodeKey, TextNode>()
  // Copying a node asks for the active editor, which a bare `state.read` has not got.
  current.read(
    () =>
      $eachNode($getRoot(), (node) => {
        if (!$isTextNode(node) || $isTabNode(node)) return
        const text = $textWithEscapes(node)
        if (text === null) return
        const copy = $cloneWithProperties(node)
        copy.__text = text
        swapped.set(node.getKey(), copy)
      }),
    { editor },
  )
  if (swapped.size === 0) return read()

  const state = current.clone(null)
  state._nodeMap = new Map([...state._nodeMap, ...swapped])
  return state.read(read, { editor })
}

/** Write the placeholders of an exported document as the escapes they stand for. */
export function decodeMarkdownEscapes(markdown: string): string {
  return markdown
    .replace(/(\\*)\u2E17([\uE521-\uE57E])\u2E17/g, (_match, before: string, privateUse: string) =>
      // A backslash typed right before the escape would escape it in turn.
      `${before.length % 2 === 1 ? `${before}\\` : before}\\${placeholderCharacter(privateUse)}`,
    )
    .replaceAll(RAW_BACKSLASH, '\\')
}
