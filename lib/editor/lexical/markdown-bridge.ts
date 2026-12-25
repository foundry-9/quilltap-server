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
 * How many times a document is read over to find the lines that cannot have
 * their escapes remembered. Enough to single out one such line among a
 * thousand; past it, what is still in doubt is read plainly.
 */
const ESCAPE_SEARCH_READS = 24

/** What each plain reading of one document says, by the Markdown read: most trials share one. */
type PlainReadings = Map<string, string>

/**
 * Read `encoded` into the root and say whether the tree is the one the plain
 * `markdown` gives. The tree is left as read, with what landed in code, table
 * cells and links put back.
 */
function $readEncoded(
  markdown: string,
  encoded: string,
  transformers: Transformer[],
  plainReadings: PlainReadings,
): boolean {
  const reference = referenceMarkdown(markdown, encoded)
  let plain = plainReadings.get(reference)
  if (plain === undefined) {
    $convertFromMarkdownString(reference, transformers, undefined, true)
    plain = $treeSignature()
    plainReadings.set(reference, plain)
  }
  $convertFromMarkdownString(encoded, transformers, undefined, true)
  $restoreVerbatimEscapes()
  return $treeSignature() === plain
}

/**
 * `markdown` with the escapes of the lines that can keep them written as
 * placeholders, when the document as a whole cannot: the lines are halved
 * until those that change the reading are found, and they alone are left
 * plain (#868). Null when no line can keep its escapes.
 */
function $encodeWhatReadsTheSame(
  markdown: string,
  encoded: string,
  transformers: Transformer[],
  plainReadings: PlainReadings,
): string | null {
  const plainLines = markdown.split('\n')
  const encodedLines = encoded.split('\n')
  const mixed = (lines: readonly number[]): string => {
    const out = [...plainLines]
    for (const i of lines) out[i] = encodedLines[i]
    return out.join('\n')
  }
  let reads = ESCAPE_SEARCH_READS
  const keepers = (lines: number[]): number[] => {
    if (lines.length === 0 || reads <= 0) return []
    reads--
    if ($readEncoded(markdown, mixed(lines), transformers, plainReadings)) return lines
    if (lines.length === 1) return []
    const half = lines.length >> 1
    return [...keepers(lines.slice(0, half)), ...keepers(lines.slice(half))]
  }
  const candidates = plainLines.flatMap((line, i) => (line === encodedLines[i] ? [] : [i]))
  // The whole set is known to fail, so the search starts with its halves.
  const half = candidates.length >> 1
  const kept = [...keepers(candidates.slice(0, half)), ...keepers(candidates.slice(half))]
  return kept.length === 0 ? null : mixed(kept)
}

/**
 * Read `markdown` into the root, with its backslash escapes and numeric
 * character references remembered (see [[markdown-escapes]]). A document is
 * never read differently for that: if the tree is not the one the plain
 * Markdown gives, the lines that make the difference are read plainly, and
 * only their escapes are lost on the next save as Lexical loses them. If no
 * set of lines can be found, the whole document is read plainly.
 */
function $convertFromMarkdown(markdown: string, transformers: Transformer[]): void {
  const encoded = encodeMarkdownEscapes(markdown)
  if (encoded === markdown) {
    $convertFromMarkdownString(markdown, transformers, undefined, true)
    return
  }

  const plainReadings: PlainReadings = new Map()
  if ($readEncoded(markdown, encoded, transformers, plainReadings)) {
    $restoreMarkdownEscapes()
    return
  }
  // Lines that each read the same may not do so together, so the set is read once more.
  const partly = $encodeWhatReadsTheSame(markdown, encoded, transformers, plainReadings)
  if (partly !== null && $readEncoded(markdown, partly, transformers, plainReadings)) {
    $restoreMarkdownEscapes()
    return
  }
  $convertFromMarkdownString(markdown, transformers, undefined, true)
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
