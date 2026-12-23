'use client'

/**
 * SmartTypographyPlugin
 *
 * Layer 1.6, Part B (Tier C — the adapter): turns `--` into an en dash, `---`
 * into an em dash and `...` into an ellipsis as the writer types, in the Salon
 * composer and the Document Mode rich editor.
 *
 * Unlike Part A's quote curling — which happens at render time and never
 * touches a stored byte — these substitutions write real characters into the
 * message. That is deliberate: a writer typing `--` unambiguously means a dash,
 * the hyphen being a keyboard workaround for a character with no key, so the
 * dash is genuinely part of what was written and belongs in the content. It is
 * also why dashes are permanently OFF at render time: `run it with --verbose`
 * must survive being written in prose, and here it does, because the writer
 * sees the dash appear and hits Backspace once.
 *
 * **Every decision lives in `lib/smart-typography/engine.ts`, not here.** This
 * file is keystroke plumbing that knows about Lexical; quilltap-v5 rewrites it
 * against ProseMirror and copies the engine verbatim. If an `if` about dashes
 * appears below, it is in the wrong file.
 *
 * Behavior:
 * - Registered at COMMAND_PRIORITY_NORMAL, above TextReplacementPlugin's LOW,
 *   so `.` resolves as typography before it resolves as a word boundary — see
 *   "Interaction with Layer 1.5" below.
 * - Code is never rewritten: fenced blocks and inline `code` runs both bail via
 *   the shared `$isInCodeContext()` guard (bug 63).
 * - IME composition skips the plugin.
 * - Paste does NOT trigger (paste arrives via clipboard events, not keystrokes).
 * - One `editor.update` tagged "smart-typography" per substitution, so a single
 *   Cmd/Ctrl+Z restores the literal `--` or `...`.
 * - Backspace immediately after a substitution restores the literal characters
 *   too. Both are required: Cmd-Z is what the documentation says, Backspace is
 *   what a writer's hands actually do, and v5 gets the latter for free from
 *   ProseMirror's `undoInputRule`. The two apps must agree on a key this common.
 *
 * ## Interaction with Layer 1.5
 *
 * `.` is a word-boundary trigger for text replacement as well. Lexical's
 * `triggerCommandListeners` loops `for (let i = 4; i >= 0; i--)`, so NORMAL (2)
 * runs before LOW (1). With a rule `Aris → Aristarchus the Wise` and the writer
 * typing `Aris...`:
 *
 * | Keystroke | Smart typography       | Text replacement          | Buffer                  |
 * | --------- | ---------------------- | ------------------------- | ----------------------- |
 * | `.` 1st   | `before` = `is`, no    | replaces `Aris`, adds `.` | `Aristarchus the Wise.`  |
 * | `.` 2nd   | `before` = `e.`, no    | no match (empty word)     | `Aristarchus the Wise..` |
 * | `.` 3rd   | `before` = `..` → `…`  | never sees it             | `Aristarchus the Wise…`  |
 *
 * Correct in both features, which is the point of fixing the order rather than
 * leaving it to registration accident.
 *
 * @module components/chat/lexical/plugins/SmartTypographyPlugin
 */

import { useEffect, useRef } from 'react'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import type { SmartTypographyOptions } from '@/lib/smart-typography/engine'
import { registerSmartTypography } from '@/lib/editor/lexical/plugins/smart-typography'

export function SmartTypographyPlugin(): null {
  const [editor] = useLexicalComposerContext()
  const { data: chatSettings } = useChatSettingsQuery()

  // Keep the latest settings in a ref so the registered command handler doesn't
  // need re-registering every time they change.
  const optionsRef = useRef<SmartTypographyOptions>({ dashes: true, ellipsis: true })

  useEffect(() => {
    optionsRef.current = {
      dashes: chatSettings?.smartTypographySettings?.dashes ?? true,
      ellipsis: chatSettings?.smartTypographySettings?.ellipsis ?? true,
    }
  }, [chatSettings?.smartTypographySettings?.dashes, chatSettings?.smartTypographySettings?.ellipsis])

  // The handlers (and the Backspace revert memo) live in
  // `lib/editor/lexical/plugins/smart-typography.ts`, where the Angular editor
  // registers them too (5.0 port, A7).
  useEffect(() => registerSmartTypography(editor, { getOptions: () => optionsRef.current }), [editor])

  return null
}

export default SmartTypographyPlugin
