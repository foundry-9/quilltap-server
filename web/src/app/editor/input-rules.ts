/**
 * Markdown typed into the editor becomes what it means: `# ` a heading, `- `
 * a list, `**bold**` bold. The port of Lexical's `MarkdownShortcutPlugin` as
 * React mounts it, over the editor's own transformer set
 * (`composerTransformers`, `lib/editor/lexical/markdown-bridge.ts`).
 *
 * There is no rule for a single `*`: React leaves `ITALIC_STAR` out, because
 * `*narration*` is roleplay markup and must stay literal text.
 *
 * A block rule fires on the space that completes it, at the start of a block
 * that stands directly in the document and is not a code block. An inline
 * rule fires on its closing delimiter.
 */

import { InputRule, inputRules } from 'prosemirror-inputrules'
import type { MarkType, Node as PMNode } from 'prosemirror-model'
import { TextSelection, type EditorState, type Plugin, type Transaction } from 'prosemirror-state'

import { editorSchema } from './schema'

const { nodes: N, marks: M } = editorSchema

/** The block a block rule may rewrite, or null. */
function ruleBlock(state: EditorState, start: number): { node: PMNode; pos: number } | null {
  const $start = state.doc.resolve(start)
  if ($start.depth !== 1 || $start.parentOffset !== 0) return null
  const node = $start.parent
  if (!node.isTextblock || node.type === N['code_block']) return null
  return { node, pos: $start.before() }
}

/**
 * A block rule: the typed marker (`start`..`end`, at the start of the block)
 * is removed and the block is rebuilt by `build` from what is left of it.
 */
function blockRule(
  pattern: RegExp,
  build: (tr: Transaction, block: { node: PMNode; pos: number }, match: RegExpMatchArray) => number | null,
): InputRule {
  return new InputRule(pattern, (state, match, start, end) => {
    const block = ruleBlock(state, start)
    if (!block) return null
    const tr = state.tr.delete(start, end)
    const rest = tr.doc.nodeAt(block.pos)
    if (!rest) return null
    const caret = build(tr, { node: rest, pos: block.pos }, match)
    if (caret === null) return null
    return tr.setSelection(TextSelection.create(tr.doc, caret))
  })
}

function isListOf(node: PMNode | null, listType: string): boolean {
  return !!node && node.type === N['list'] && node.attrs['listType'] === listType
}

/**
 * The block becomes a list item (Lexical's `listReplace`): the first item of
 * a list of its type right after it, else the last of one right before it,
 * else a new list.
 */
function intoList(
  tr: Transaction,
  block: { node: PMNode; pos: number },
  listType: 'bullet' | 'number' | 'check',
  attrs: { start?: number; marker?: string | null; checked?: boolean },
): number {
  const { node, pos } = block
  const index = tr.doc.resolve(pos).index()
  const previous = index > 0 ? tr.doc.child(index - 1) : null
  const next = index < tr.doc.childCount - 1 ? tr.doc.child(index + 1) : null
  const item = N['list_item'].create({ checked: listType === 'check' ? attrs.checked === true : null }, node.content)
  const end = pos + node.nodeSize

  if (isListOf(next, listType)) {
    tr.delete(pos, end)
    tr.insert(pos + 1, item)
    return pos + 2
  }
  if (isListOf(previous, listType)) {
    tr.delete(pos, end)
    tr.insert(pos - 1, item)
    return pos
  }
  tr.replaceWith(
    pos,
    end,
    N['list'].create({ listType, start: attrs.start ?? 1, marker: attrs.marker ?? null }, item),
  )
  return pos + 2
}

/** A marker other than `-` is remembered, so the list is saved with the bullet it was typed with. */
function markerOf(char: string | undefined): string | null {
  return char === '*' || char === '+' ? char : null
}

const blockRules: InputRule[] = [
  // `# ` to `###### `: a heading.
  blockRule(/^(#{1,6})\s$/, (tr, { node, pos }, match) => {
    tr.replaceWith(pos, pos + node.nodeSize, N['heading'].create({ tag: `h${match[1].length}` }, node.content))
    return pos + 1
  }),
  // `> `: a quote, or another line of the quote right before it.
  blockRule(/^>\s$/, (tr, { node, pos }) => {
    const index = tr.doc.resolve(pos).index()
    const previous = index > 0 ? tr.doc.child(index - 1) : null
    if (previous && previous.type === N['quote']) {
      tr.delete(pos, pos + node.nodeSize)
      tr.insert(pos - 1, [N['line_break'].create(), ...contentNodes(node)])
      return pos
    }
    tr.replaceWith(pos, pos + node.nodeSize, N['quote'].create(null, node.content))
    return pos + 1
  }),
  // `[ ] ` or `[x] `: a check list. (After `- ` the block is already a bullet
  // item, where block rules do not run: React's editor is the same.)
  blockRule(/^\s*(?:[-*+]\s)?\s?(\[(\s|x)?\])\s$/i, (tr, block, match) =>
    intoList(tr, block, 'check', {
      checked: (match[2] ?? '').toLowerCase() === 'x',
      marker: markerOf(match[0].trim()[0]),
    }),
  ),
  // `- `, `* ` or `+ `: a bullet list.
  blockRule(/^\s*([-*+])\s$/, (tr, block, match) => intoList(tr, block, 'bullet', { marker: markerOf(match[1]) })),
  // `1. `: a numbered list that starts at the number typed.
  blockRule(/^\s*(\d{1,})\.\s$/, (tr, block, match) => intoList(tr, block, 'number', { start: Number(match[1]) })),
  // ``` and a language, then a space: a code block.
  blockRule(/^[ \t]*(`{3,})([\w-]+)?\s$/, (tr, { node, pos }, match) => {
    const text = node.textBetween(0, node.content.size, '', (leaf) => (leaf.type === N['line_break'] ? '\n' : ''))
    tr.replaceWith(
      pos,
      pos + node.nodeSize,
      N['code_block'].create(
        { language: match[2] ?? null, fence: match[1].length > 3 ? match[1] : null },
        text === '' ? null : editorSchema.text(text),
      ),
    )
    return pos + 1
  }),
]

function contentNodes(node: PMNode): PMNode[] {
  const out: PMNode[] = []
  node.forEach((child) => out.push(child))
  return out
}

/**
 * An inline rule: `<delimiter>text<delimiter>` gets `mark` over the text and
 * loses the delimiters, when the closing delimiter is typed. Group 1 is the
 * text. Not in a block that takes no marks (a code block), so delimiters are
 * never stripped there.
 */
function markRule(pattern: RegExp, mark: MarkType): InputRule {
  return new InputRule(pattern, (state, match, start, end) => {
    const content = match[1]
    if (content == null) return null
    if (!state.doc.resolve(start).parent.type.allowsMarkType(mark)) return null

    const leading = match[0].search(/\S/)
    const contentStart = start + match[0].indexOf(content)
    const contentEnd = contentStart + content.length
    const tr = state.tr
    if (contentEnd < end) tr.delete(contentEnd, end)
    if (contentStart > start + leading) tr.delete(start + leading, contentStart)
    const from = start + leading
    tr.addMark(from, from + content.length, mark.create())
    tr.removeStoredMark(mark)
    return tr
  })
}

let linkId = 1_000_000

const inlineRules: InputRule[] = [
  // `_italic_`, never inside a word.
  markRule(/(?:^|[^\w_])_((?:[^_\s][^_]*[^_\s])|[^_\s])_$/, M['italic']),
  // `**bold**`.
  markRule(/\*\*((?:[^*\s][^*]*[^*\s])|[^*\s])\*\*$/, M['bold']),
  // `__bold__`, never inside a word. Saved as `**bold**`, as React saves it.
  markRule(/(?:^|[^\w_])__((?:[^_\s][^_]*[^_\s])|[^_\s])__$/, M['bold']),
  // `` `code` ``.
  markRule(/`((?:[^`\s][^`]*[^`\s])|[^`\s])`$/, M['code']),
  // `~~strikethrough~~`.
  markRule(/~~((?:[^~\s][^~]*[^~\s])|[^~\s])~~$/, M['strikethrough']),
  // `==highlight==`.
  markRule(/==((?:[^=\s][^=]*[^=\s])|[^=\s])==$/, M['highlight']),
  // `[text](address)` or `[text](address "title")`: a link, on the closing bracket.
  new InputRule(/(?<!!)\[([^[\]]+)\]\(([^()\s]+)(?:\s"((?:[^"]*\\")*[^"]*)"\s?)?\)$/, (state, match, start, end) => {
    const [, text, url, title] = match
    if (!state.doc.resolve(start).parent.type.allowsMarkType(M['link'])) return null
    const mark = M['link'].create({ url, title: title ?? null, id: ++linkId })
    const marks = state.doc.resolve(start).marks()
    return state.tr.replaceWith(start, end, editorSchema.text(text, mark.addToSet(marks)))
  }),
]

/** The Markdown shortcuts, as one plugin. */
export function markdownInputRules(): Plugin {
  return inputRules({ rules: [...blockRules, ...inlineRules] })
}
