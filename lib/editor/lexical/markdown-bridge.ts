/**
 * The Markdown ⇄ Lexical bridge: the transformer set and the two conversions
 * every Quilltap editor reads and writes Markdown with.
 *
 * Messages and documents are stored as Markdown strings. The app's editor
 * converts through this module, from its own plugins and from the Markdown
 * codec (`lib/editor/markdown-codec.ts`). One copy, so the two cannot write
 * different bytes for the same document.
 *
 * Critical design note: uses a custom transformer set that maps italic to
 * underscore (_text_) rather than asterisk (*text*), because single asterisks
 * are widely used as roleplay narration delimiters and must survive roundtrip
 * as literal text.
 *
 * @module lib/editor/lexical/markdown-bridge
 */

import type { LexicalEditor } from 'lexical'
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  BOLD_STAR,
  BOLD_UNDERSCORE,
  ITALIC_UNDERSCORE,
  INLINE_CODE,
  CODE,
  HEADING,
  ORDERED_LIST,
  UNORDERED_LIST,
  CHECK_LIST,
  QUOTE,
  LINK,
  STRIKETHROUGH,
  HIGHLIGHT,
  type Transformer,
  type ElementTransformer,
  type TextMatchTransformer,
} from '@lexical/markdown'

import { TABLE_TRANSFORMER } from './table-transformer'
import {
  applyListIndentUnit,
  detectListIndentUnit,
  getListIndentUnit,
  normalizeListIndentForLexical,
  setListIndentUnit,
} from './list-indentation'
import {
  $readWithEscapes,
  $restoreMarkdownEscapes,
  $restoreVerbatimEscapes,
  $treeSignature,
  decodeMarkdownEscapes,
  encodeMarkdownEscapes,
  referenceMarkdown,
} from './markdown-escapes'

/**
 * Case-insensitive CHECK_LIST transformer.
 *
 * Lexical's built-in CHECK_LIST uses `match[3] === 'x'` (case-sensitive) to
 * determine checked state, so `[X]` renders as unchecked. This wrapper
 * normalizes the capture group to lowercase before delegating to the original.
 */
const CASE_INSENSITIVE_CHECK_LIST: ElementTransformer = {
  ...CHECK_LIST,
  replace(...args) {
    const match = args[2]
    if (match[3] && match[3].toLowerCase() === 'x') {
      match[3] = 'x'
    }
    return CHECK_LIST.replace(...args)
  },
}

/**
 * Custom transformer set, around the document-reference transformer of the
 * editor that holds it (see `./doc-reference`).
 *
 * Excludes ITALIC_STAR and BOLD_ITALIC_STAR to prevent *narration* from
 * being converted to italic nodes. The app convention uses _text_ for italic
 * (see MARKDOWN_FORMATS in lib/chat/annotations.ts).
 */
export function composerTransformers(docReference: TextMatchTransformer): Transformer[] {
  return [
    // Text format transformers — underscore-based italic only
    BOLD_STAR,
    BOLD_UNDERSCORE,
    ITALIC_UNDERSCORE,
    STRIKETHROUGH,
    INLINE_CODE,
    HIGHLIGHT,
    // Element transformers — CHECK_LIST must precede UNORDERED_LIST/ORDERED_LIST
    // because their regexps overlap and first match wins
    HEADING,
    QUOTE,
    CODE,
    CASE_INSENSITIVE_CHECK_LIST,
    UNORDERED_LIST,
    ORDERED_LIST,
    // Text match transformers. The document reference (`#[path](qtap://…)`)
    // precedes LINK: both match the same span and the first one listed wins.
    docReference,
    LINK,
    // Multiline element transformers
    TABLE_TRANSFORMER,
  ]
}

export const DEFAULT_PRESERVED_MARKDOWN_CHARS = ['*', '_', '`', '~'] as const

/**
 * Strip Lexical's automatic markdown escapes for the selected characters. The
 * escapes the document itself was written with are placeholders when this runs
 * (see [[markdown-escapes]]), so it does not take those.
 *
 * This runs on export only, so editor behavior is unchanged while typing. The
 * goal is byte-fidelity for plain punctuation in Document Mode writes.
 */
export function stripMarkdownEscapes(markdown: string, chars: string[]): string {
  const filtered = Array.from(new Set(chars.filter((char) => char.length === 1 && char !== '\\')))
  if (filtered.length === 0) return markdown

  const escapedClass = filtered
    .map((char) => char.replace(/[\\\]\^-]/g, '\\$&'))
    .join('')

  return markdown.replace(new RegExp(`\\\\([${escapedClass}])`, 'g'), '$1')
}

function normalizeExportMarkdown(markdown: string, chars: string[]): string {
  return chars.length > 0 ? stripMarkdownEscapes(markdown, chars) : markdown
}

/**
 * Read `markdown` into the root, with its backslash escapes remembered (see
 * [[markdown-escapes]]). A document is never read differently for that: if the
 * tree is not the one the plain Markdown gives, the plain one is loaded, and
 * its escapes are lost on the next save as Lexical loses them.
 */
function $convertFromMarkdown(markdown: string, transformers: Transformer[]): void {
  const encoded = encodeMarkdownEscapes(markdown)
  if (encoded === markdown) {
    $convertFromMarkdownString(markdown, transformers, undefined, true)
    return
  }

  $convertFromMarkdownString(referenceMarkdown(markdown, encoded), transformers, undefined, true)
  const plain = $treeSignature()
  $convertFromMarkdownString(encoded, transformers, undefined, true)
  $restoreVerbatimEscapes()
  if ($treeSignature() === plain) $restoreMarkdownEscapes()
  else $convertFromMarkdownString(markdown, transformers, undefined, true)
}

/**
 * Load markdown into the editor.
 *
 * List indentation is put onto the four-space grid Lexical's importer counts
 * in (see [[list-indentation]]) — without this, the two-space nesting that most
 * documents use collapses to a flat list — and the document's own indentation
 * unit is remembered so {@link $exportMarkdownWith} hands it back unchanged, as
 * are its backslash escapes.
 *
 * Must be called inside `editor.update()`.
 */
export function $importMarkdownWith(editor: LexicalEditor, markdown: string, transformers: Transformer[]): void {
  setListIndentUnit(editor, detectListIndentUnit(markdown))
  $convertFromMarkdown(normalizeListIndentForLexical(markdown), transformers)
}

/**
 * Serialise the editor back to markdown, re-indenting sub-lists to the unit the
 * loaded document used so a save doesn't churn every nested line.
 *
 * Must be called inside `editor.update()` or `editorState.read()`.
 */
export function $exportMarkdownWith(
  editor: LexicalEditor,
  preserveChars: string[],
  transformers: Transformer[],
): string {
  const raw = $readWithEscapes(editor, () => $convertToMarkdownString(transformers, undefined, true))
  return applyListIndentUnit(
    decodeMarkdownEscapes(normalizeExportMarkdown(raw, preserveChars)),
    getListIndentUnit(editor),
  )
}
