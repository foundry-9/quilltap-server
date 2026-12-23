'use client';

import { useEffect } from 'react';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { DEFAULT_TOUCH_RETURN, type TouchReturn } from '@/lib/keyboard/touch-return';
import { registerComposerKeyboard, type ComposerSubmitOptions } from '@/lib/editor/lexical/plugins/keyboard';

// The Enter handler and the code-block escape live in
// `lib/editor/lexical/plugins/keyboard.ts`, where the Angular editor registers
// them too (5.0 port, A7).
export type { ComposerSubmitOptions };

/**
 * KeyboardPlugin - Handles keyboard behavior for the chat composer
 *
 * Manages two modes, with the chords from the shortcut registry
 * (`lib/keyboard/shortcuts.ts`, the `composer.*` entries):
 * - Chat mode: Enter to submit, Shift+Enter for new line
 * - Chat mode on a touch keyboard (`lib/keyboard/touch-return.ts`): while the
 *   pointer is coarse and the browser's setting is `'newline'`, a plain Enter
 *   adds a new line and Cmd/Ctrl+Enter (or the Send button) submits
 * - Composition mode: Cmd+Enter (Mac) or Ctrl+Enter (non-Mac) to submit
 * - Either mode: Cmd/Ctrl+Shift+Enter submits as established fact
 *
 * Also handles code block escape: pressing Enter on a blank trailing
 * line inside a code block exits the block and creates a new paragraph.
 */
interface KeyboardPluginProps {
  /** Whether document editing mode is enabled */
  documentEditingMode: boolean;
  /** Callback to submit the message */
  onSubmit: (opts?: ComposerSubmitOptions) => void;
  /**
   * What a plain Enter does in chat mode on a touch keyboard: the browser's
   * setting (`TouchReturnProvider`). Defaults to `'newline'`.
   */
  touchReturn?: TouchReturn;
}

export default function KeyboardPlugin({
  documentEditingMode,
  onSubmit,
  touchReturn = DEFAULT_TOUCH_RETURN,
}: KeyboardPluginProps) {
  const [editor] = useLexicalComposerContext();

  useEffect(
    () => registerComposerKeyboard(editor, { documentEditingMode, onSubmit, touchReturn }),
    [editor, documentEditingMode, onSubmit, touchReturn],
  );

  return null;
}
