/**
 * What the formatting toolbar's buttons do, on both of its surfaces: the rich
 * editor (Lexical) and the source view (a plain textarea). A source function
 * takes the textarea's text and selection and answers the new text and caret;
 * the caller writes them back.
 *
 * @module lib/editor/formatting-toolbar
 */

import { $createCodeNode, $isCodeNode } from '@lexical/code'
import { $createQuoteNode, type HeadingTagType } from '@lexical/rich-text'
import { $setBlocksType } from '@lexical/selection'
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  FORMAT_TEXT_COMMAND,
  type LexicalEditor,
} from 'lexical'

import { delimiterToPrefixSuffix, type MarkdownFormatConfig } from '@/lib/chat/annotations'
import { insertTagPrefix, lineStartAt, toggleLinePrefix, toggleWrap, type TextResult, type TextState } from '@/lib/chat/text-transforms'
import type { NarrationDelimiters, TemplateDelimiter } from '@/lib/schemas/template.types'

import { detectListIndentUnit, indentSourceLines, outdentSourceLines } from './lexical/list-indentation'
import {
  INSERT_HEADING_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
} from './lexical/plugins/formatting-commands'

/** One Markdown button's format. */
export type MarkdownFormatType = MarkdownFormatConfig['type']

export interface RoleplayTemplateWithDelimiters {
  id: string
  name: string
  description: string | null
  isBuiltIn: boolean
  delimiters?: TemplateDelimiter[]
  /** `false` ⇒ `**` means nothing in this template, so Bold is withheld. */
  markdownAsterisks?: boolean
}

/**
 * Accessible name for a Markdown button: the tooltip's plain words ("Bold"),
 * followed by the letters and digits a person can see when the words don't
 * already contain them ("Heading 4, H4"; "Ordered List, 1"), so a
 * voice-control user can say what they see (2.5.3). Never in parentheses:
 * words in parentheses do not count as part of the name for that rule.
 */
export function markdownButtonName(format: { label: string; tooltip: string }): string {
  const { label, tooltip } = format
  const shown = label.replace(/[^A-Za-z0-9]+/g, ' ').trim()
  return shown && !tooltip.toLowerCase().includes(shown.toLowerCase()) ? `${tooltip}, ${shown}` : tooltip
}

/**
 * Hide a toolbar divider that has no group beside it on its own row.
 *
 * The toolbar's sections are `display: contents`, so every button wraps in one
 * flow, and a divider can land at the start or end of a wrapped row, where it
 * separates nothing. A divider stays visible only when the item before it and
 * the item after it share its row. It is hidden with `visibility` (via
 * `data-wrapped`), never `display`, so hiding one cannot reflow the toolbar and
 * change the answer.
 */
export function markStrandedDividers(toolbar: HTMLElement) {
  const items: HTMLElement[] = []
  for (const child of Array.from(toolbar.children) as HTMLElement[]) {
    if (child.classList.contains('qt-formatting-toolbar-section')) {
      items.push(...(Array.from(child.children) as HTMLElement[]))
    } else {
      items.push(child)
    }
  }
  const rowOf = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return Math.round(r.top + r.height / 2)
  }
  items.forEach((item, i) => {
    if (!item.classList.contains('qt-formatting-toolbar-divider')) return
    const prev = items[i - 1]
    const next = items[i + 1]
    const row = rowOf(item)
    const stranded = !prev || !next || Math.abs(rowOf(prev) - row) > 2 || Math.abs(rowOf(next) - row) > 2
    if (stranded) item.dataset.wrapped = 'true'
    else delete item.dataset.wrapped
  })
}

/** Reports, on every editor update, whether the caret is inside a code block. Returns the unregister. */
export function registerCodeBlockWatch(editor: LexicalEditor, onChange: (inCodeBlock: boolean) => void): () => void {
  return editor.registerUpdateListener(({ editorState }) => {
    editorState.read(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) {
        onChange(false)
        return
      }
      const anchorNode = selection.anchor.getNode()
      const parent = anchorNode.getParent()
      onChange(parent !== null && $isCodeNode(parent))
    })
  })
}

// ── The source view ─────────────────────────────────────────────────

/** A textarea's text and selection. */
export function sourceState(textarea: HTMLTextAreaElement): TextState {
  return { value: textarea.value, start: textarea.selectionStart, end: textarea.selectionEnd }
}

/** Prefix each line in the selection (or the current line) with a string. */
function prefixLines({ value, start, end }: TextState, linePrefix: string): TextResult {
  // Expand selection to full lines
  const lineStart = lineStartAt(value, start)
  const lineEnd = value.indexOf('\n', end)
  const actualEnd = lineEnd === -1 ? value.length : lineEnd

  const lines = value.slice(lineStart, actualEnd).split('\n')
  const prefixed = lines.map((line) => `${linePrefix}${line}`).join('\n')
  return { value: value.slice(0, lineStart) + prefixed + value.slice(actualEnd), cursor: lineStart + prefixed.length }
}

/** A Markdown button pressed in the source view. Null for a format with no source form. */
export function formatSource(state: TextState, type: MarkdownFormatType): TextResult | null {
  switch (type) {
    case 'bold':
      return toggleWrap(state, '**', '**')
    case 'italic':
      return toggleWrap(state, '_', '_')
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const level = parseInt(type.slice(1))
      return prefixLines(state, '#'.repeat(level) + ' ')
    }
    case 'ul':
      return prefixLines(state, '- ')
    case 'ol':
      return prefixLines(state, '1. ')
    case 'blockquote':
      return prefixLines(state, '> ')
    default:
      return null
  }
}

/** The code button in the source view: inline backticks round a selection, else a fenced block at the caret. */
export function codeSource(state: TextState): TextResult {
  const { start, end, value } = state
  if (value.slice(start, end)) {
    // Toggle inline code backticks on selection
    return toggleWrap(state, '`', '`')
  }
  // Insert fenced code block
  const before = value.slice(0, start)
  const after = value.slice(end)
  const needsNewlineBefore = before.length > 0 && !before.endsWith('\n') ? '\n' : ''
  const needsNewlineAfter = after.length > 0 && !after.startsWith('\n') ? '\n' : ''
  const block = `${needsNewlineBefore}\`\`\`\n\n\`\`\`${needsNewlineAfter}`
  // Place cursor inside the code block (after opening ```)
  return { value: before + block + after, cursor: before.length + needsNewlineBefore.length + 4 }
}

/** The indent and outdent buttons in the source view: only list items move. */
export function indentSource(state: TextState, direction: 'indent' | 'outdent'): TextResult {
  const unit = detectListIndentUnit(state.value)
  return direction === 'indent' ? indentSourceLines(state, unit) : outdentSourceLines(state, unit)
}

/** A roleplay delimiter's button in the source view, by the delimiter's kind. */
export function delimitSource(state: TextState, delimiter: TemplateDelimiter): TextResult {
  if (delimiter.kind === 'linePrefix') return toggleLinePrefix(state, delimiter.marker)
  if (delimiter.kind === 'tagPrefix') return insertTagPrefix(state, delimiter.open, delimiter.close)
  const { prefix, suffix } = delimiterToPrefixSuffix(delimiter)
  return toggleWrap(state, prefix, suffix)
}

// ── The rich editor ─────────────────────────────────────────────────

/** A Markdown button pressed over the rich editor. With no selection it acts at the end of the first block. */
export function formatEditor(editor: LexicalEditor, type: MarkdownFormatType): void {
  editor.update(() => {
    let selection = $getSelection()
    if (!$isRangeSelection(selection)) {
      const root = $getRoot()
      const firstChild = root.getFirstChild()
      if (firstChild) {
        firstChild.selectEnd()
        selection = $getSelection()
      }
      if (!$isRangeSelection(selection)) return
    }

    switch (type) {
      case 'bold':
        editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'bold')
        break
      case 'italic':
        editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'italic')
        break
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        editor.dispatchCommand(INSERT_HEADING_COMMAND, type as HeadingTagType)
        break
      case 'ul':
        editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)
        break
      case 'ol':
        editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)
        break
      case 'blockquote':
        $setBlocksType(selection, () => $createQuoteNode())
        break
    }
  })
}

/** The code button over the rich editor: inline code on a selection, else the block into or out of a code block. */
export function toggleEditorCode(editor: LexicalEditor): void {
  editor.update(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return

    if (!selection.isCollapsed()) {
      editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'code')
      return
    }

    const anchorNode = selection.anchor.getNode()
    const codeBlock = anchorNode.getParent()

    if (codeBlock && $isCodeNode(codeBlock)) {
      const text = codeBlock.getTextContent()
      const paragraph = $createParagraphNode()
      if (text) {
        paragraph.append($createTextNode(text))
      }
      codeBlock.replace(paragraph)
      paragraph.selectEnd()
    } else {
      $setBlocksType(selection, () => $createCodeNode())
    }
  })
}

// ── The roleplay template's buttons ─────────────────────────────────

/**
 * The delimiter buttons, in order: the narration button built from the
 * template's narration delimiters, then the template's own, without any whose
 * delimiters are the narration's.
 */
export function toolbarDelimiters(
  narrationDelimiters: NarrationDelimiters | null | undefined,
  delimiters: readonly TemplateDelimiter[] | undefined,
): TemplateDelimiter[] {
  if (!narrationDelimiters) return [...(delimiters ?? [])]

  const narPrefix = Array.isArray(narrationDelimiters) ? narrationDelimiters[0] : narrationDelimiters
  const narSuffix = Array.isArray(narrationDelimiters) ? narrationDelimiters[1] : narrationDelimiters

  const btn: TemplateDelimiter = {
    kind: 'wrap',
    name: 'Narration',
    buttonName: 'Nar',
    delimiters: narrationDelimiters,
    style: 'qt-chat-narration',
  }

  // Remove any template delimiter whose delimiters match the narration delimiters
  const filtered = (delimiters ?? []).filter((d) => {
    const { prefix, suffix } = delimiterToPrefixSuffix(d)
    return prefix !== narPrefix || suffix !== narSuffix
  })

  return [btn, ...filtered]
}
