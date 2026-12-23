/**
 * Text replacement (the Lexical adapter)
 *
 * Layer 1.5 of the composer spellcheck/autocorrect plan: applies user-defined
 * word-boundary text replacements while typing. Listens for trigger characters
 * via KEY_DOWN_COMMAND at COMMAND_PRIORITY_LOW so other handlers (Enter
 * submission, composition mode, etc.) get first dibs.
 *
 * Behavior:
 * - Only fires when the cursor is at the end of a TextNode (mid-edits skip).
 * - Replacement and trigger char are inserted in a single editor.update tagged
 *   "text-replacement" so a single Cmd-Z reverts to the literal typed text.
 * - IME composition skips the plugin.
 * - Code is never rewritten: fenced blocks and inline `code` runs both bail via
 *   the shared $isInCodeContext() guard (bug 63).
 * - Paste does NOT trigger (paste arrives via clipboard events, not keystrokes).
 * - Newline (Enter) is intentionally NOT a trigger in v1 — submission /
 *   paragraph-break handlers own that key.
 *
 * Framework-free: React's `TextReplacementPlugin` and the Angular editor both
 * register through {@link registerTextReplacement} (5.0 port, A7).
 *
 * @module lib/editor/lexical/plugins/text-replacement
 */

import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $getNodeByKey,
  KEY_DOWN_COMMAND,
  COMMAND_PRIORITY_LOW,
  type TextNode,
  type LexicalEditor,
} from 'lexical'

import { findReplacement, type CompiledRules } from '@/lib/text-replacement/rules'
import { $isInCodeContext } from '@/lib/editor/lexical/code-context'
import { TEXT_REPLACEMENT_TRIGGER_CHARS, isTextReplacementBoundary } from '@/lib/text-replacement/boundary'

interface CandidateWord {
  nodeKey: string
  startOffset: number
  endOffset: number
  word: string
}

export interface TextReplacementOptions {
  /** Whether text replacements are switched on, read on each keystroke. */
  isEnabled: () => boolean
  /** The compiled rule list, read on each keystroke. */
  getRules: () => CompiledRules
}

/** Register the KEY_DOWN handler on `editor`; returns the unregister. */
export function registerTextReplacement(
  editor: LexicalEditor,
  { isEnabled, getRules }: TextReplacementOptions,
): () => void {
  const handleKeyDown = (event: KeyboardEvent | null) => {
    if (event === null) return false
    if (!isEnabled()) return false
    const rules = getRules()
    if (rules.empty) return false
    if (editor.isComposing()) return false
    if (!TEXT_REPLACEMENT_TRIGGER_CHARS.has(event.key)) return false

    const candidate = editor.getEditorState().read<CandidateWord | null>(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null

      // Never rewrite code as it is typed — bug 63. Shared with
      // CharTypeaheadPlugin so the two bail lists cannot drift.
      if ($isInCodeContext(selection)) return null

      const anchor = selection.anchor
      const anchorNode = anchor.getNode()
      if (!$isTextNode(anchorNode)) return null

      const text = anchorNode.getTextContent()
      const offset = anchor.offset

      // Only trigger when the cursor is at the very end of the text node —
      // matches user-is-typing-at-end semantics and avoids mid-word
      // surprises.
      if (offset !== text.length) return null

      // Walk back across non-boundary chars to find the start of the word.
      let start = offset
      while (start > 0 && !isTextReplacementBoundary(text[start - 1])) start--

      if (start === offset) return null // empty word (cursor sits on a boundary)

      return {
        nodeKey: anchorNode.getKey(),
        startOffset: start,
        endOffset: offset,
        word: text.slice(start, offset),
      }
    })

    if (!candidate) return false

    const replacement = findReplacement(candidate.word, rules)
    if (replacement === undefined) return false

    event.preventDefault()
    editor.update(
      () => {
        const node = $getNodeByKey(candidate.nodeKey)
        if (!node || !$isTextNode(node)) return
        const textNode = node as TextNode
        const text = textNode.getTextContent()

        // Bail if the world has shifted under us (concurrent edit).
        if (
          candidate.endOffset > text.length ||
          text.slice(candidate.startOffset, candidate.endOffset) !== candidate.word
        ) {
          return
        }

        const triggerChar = event.key
        const newText =
          text.slice(0, candidate.startOffset) +
          replacement +
          triggerChar +
          text.slice(candidate.endOffset)
        textNode.setTextContent(newText)

        const cursor = candidate.startOffset + replacement.length + triggerChar.length
        textNode.select(cursor, cursor)
      },
      { tag: 'text-replacement' },
    )

    return true
  }

  return editor.registerCommand(KEY_DOWN_COMMAND, handleKeyDown, COMMAND_PRIORITY_LOW)
}
