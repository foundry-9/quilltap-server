'use client'

/**
 * TextReplacementPlugin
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
 * @module components/chat/lexical/plugins/TextReplacementPlugin
 */

import { useEffect, useRef } from 'react'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { useTextReplacementRules } from '@/lib/text-replacement/useTextReplacementRules'
import { registerTextReplacement } from '@/lib/editor/lexical/plugins/text-replacement'

export function TextReplacementPlugin(): null {
  const [editor] = useLexicalComposerContext()
  const { data: chatSettings } = useChatSettingsQuery()
  const { compiled } = useTextReplacementRules()

  // Keep latest values in refs so the registered command handler doesn't need
  // to be re-registered every time settings or rules change.
  const enabledRef = useRef<boolean>(true)
  const compiledRef = useRef(compiled)

  useEffect(() => {
    enabledRef.current = chatSettings?.textReplacementsEnabled ?? true
  }, [chatSettings?.textReplacementsEnabled])

  useEffect(() => {
    compiledRef.current = compiled
  }, [compiled])

  // The handler lives in `lib/editor/lexical/plugins/text-replacement.ts`,
  // where the Angular editor registers it too (5.0 port, A7).
  useEffect(
    () =>
      registerTextReplacement(editor, {
        isEnabled: () => enabledRef.current,
        getRules: () => compiledRef.current,
      }),
    [editor],
  )

  return null
}

export default TextReplacementPlugin
