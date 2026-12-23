/**
 * The framework-free half of the shared typeahead shell: how a precomputed
 * trigger becomes the match Lexical's menu works from, and how a pick
 * overwrites the trigger's text.
 *
 * Moved here from `components/chat/lexical/typeahead/useTypeaheadShell.tsx`
 * (5.0 port, A7), which keeps the hook that draws React's menu. The Angular
 * editor's typeaheads call the same functions.
 *
 * @module lib/editor/lexical/typeahead-shell
 */

import type { TextNode } from 'lexical'

/** `MenuTextMatch` of `@lexical/react`'s typeahead plugin: a trigger in the text before the caret. */
export interface TypeaheadTextMatch {
  leadOffset: number
  matchingString: string
  replaceableString: string
}

export interface TypeaheadInsertOptions {
  /**
   * Whether to append a single space after the inserted text.
   *
   * Layer 2's chips DO (a chip is a word). Emoji does NOT — an emoji is
   * punctuation-adjacent and writers frequently want `word😄` or `😄😄`. This
   * divergence is deliberate; please do not "fix" it into consistency.
   */
  trailingSpace: boolean
}

/**
 * A trigger match expressed in offsets within the anchor text node — the shape
 * `lib/char-insert/trigger.ts` (and any future Tier B detector) produces.
 */
export interface ShellTriggerMatch {
  /** Offset of the trigger character. */
  start: number
  /** Offset one past the last query character. */
  end: number
  /** The query, trigger character excluded. */
  query: string
}

/**
 * Convert a precomputed trigger match into the `MenuTextMatch` that
 * `LexicalTypeaheadMenuPlugin` expects.
 *
 * `replaceableString` must be the RAW source text of the trigger (not the
 * normalized query): Lexical measures its length to decide where to split the
 * anchor node, and the node it hands back to `onSelectOption` then contains
 * exactly the text to overwrite.
 */
export function toMenuTextMatch(textBefore: string, match: ShellTriggerMatch): TypeaheadTextMatch {
  return {
    leadOffset: match.start,
    matchingString: match.query,
    replaceableString: textBefore.slice(match.start, match.end),
  }
}

/**
 * Overwrite the split trigger node with the committed text.
 *
 * MUST run inside an `editor.update(fn, { tag })` so the whole commit is ONE
 * history entry — a single Cmd/Ctrl+Z restores the literal text the user typed.
 * That matches the Layer 1.5 undo contract.
 */
export function $insertTypeaheadText(
  nodeToReplace: TextNode | null,
  text: string,
  options: TypeaheadInsertOptions,
): void {
  if (!nodeToReplace) return

  const inserted = options.trailingSpace ? `${text} ` : text
  nodeToReplace.setTextContent(inserted)
  nodeToReplace.select(inserted.length, inserted.length)
}

/**
 * Emoji: NO trailing space. An emoji is punctuation-adjacent and writers
 * frequently want `word😄` or `😄😄`. Diverging from the chips' trailing space
 * here is deliberate — please do not "fix" it into consistency.
 */
export function $insertWithoutTrailingSpace(nodeToReplace: TextNode | null, text: string): void {
  $insertTypeaheadText(nodeToReplace, text, { trailingSpace: false })
}
