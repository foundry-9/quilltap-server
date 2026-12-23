'use client'

/**
 * Formatting Command Plugin
 *
 * Registers custom Lexical commands for each formatting action that the
 * FormattingToolbar dispatches. Handles bold, italic, headings, lists,
 * and roleplay delimiter insertion.
 *
 * Roleplay delimiters are inserted as literal text (not Lexical formatting)
 * because they must survive the markdown roundtrip as plain text markers.
 *
 * @module components/chat/lexical/plugins/FormattingCommandPlugin
 */

import { useEffect } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { registerFormattingCommands } from '@/lib/editor/lexical/plugins/formatting-commands'

// The commands, the list-item test and the handlers live in
// `lib/editor/lexical/plugins/formatting-commands.ts`, where the Angular editor
// registers them too (5.0 port, A7). They are re-exported for this module's
// callers.
export {
  INSERT_HEADING_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_BLOCKQUOTE_COMMAND,
  APPLY_DELIMITER_COMMAND,
  TOGGLE_CODE_BLOCK_COMMAND,
  INDENT_LIST_ITEM_COMMAND,
  OUTDENT_LIST_ITEM_COMMAND,
  $selectionIsInListItem,
} from '@/lib/editor/lexical/plugins/formatting-commands'

export function FormattingCommandPlugin() {
  const [editor] = useLexicalComposerContext()

  useEffect(() => registerFormattingCommands(editor), [editor])

  return null
}
