'use client'

/**
 * ComposerSyncPlugin
 *
 * Decoupled bridge between the chat composer's Lexical editor and the React
 * page. Unlike [[markdown-bridge-plugin]] (which the Scriptorium document
 * editor and the standalone markdown editor use, and which pushes the full
 * markdown string into parent state on every keystroke), this plugin keeps the
 * live text *inside* the editor and reports only:
 *
 * - `onContentChange(hasContent)` — a debounced boolean so the Send button can
 *   enable/disable. React de-dupes identical values, so the page re-renders at
 *   most when emptiness flips (≈ twice per message) rather than per keystroke.
 * - `onPersistDraft(markdown)` — a debounced full-markdown emit used purely for
 *   draft persistence. The page writes it to localStorage via refs, with no
 *   `setState`, so it never re-renders the (large) Salon tree.
 *
 * The editor is *controlled* for EXTERNAL writes only (`value`): draft restore,
 * resend-into-composer, and post-send clear flow in through `value` and are
 * pushed into the editor here. Because the editor no longer writes back to
 * `value` on keystrokes, this `value → editor` sync is free of the feedback
 * loop that the old per-keystroke bridge had to debounce around.
 *
 * Live text for sending is read imperatively via the editor handle
 * (`getMarkdown()`), not from `value`, so `value` may lag the editor while the
 * user types — which is exactly what keeps the page from re-rendering.
 *
 * @module components/chat/lexical/plugins/ComposerSyncPlugin
 */

import { useEffect, useRef } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { COMPOSER_TRANSFORMERS } from './MarkdownBridgePlugin'
import {
  createComposerSyncState,
  flushComposerSync,
  registerComposerSync,
  syncComposerValue,
} from '@/lib/editor/lexical/plugins/composer-sync'

interface ComposerSyncPluginProps {
  /**
   * External markdown value. Updated only by external events (draft restore,
   * resend, post-send clear) — NOT on keystrokes. Pushed into the editor when
   * it changes.
   */
  value: string
  /** Debounced report of whether the editor currently holds non-blank text. */
  onContentChange: (hasContent: boolean) => void
  /** Debounced full-markdown emit for draft persistence (no React state). */
  onPersistDraft?: (markdown: string) => void
  /**
   * When true (source/raw-markdown mode), the textarea owns the text and the
   * hidden Lexical editor must not be driven from `value`. The composer
   * re-syncs the editor on toggle-out via the editor handle.
   */
  suspendSync?: boolean
}

// The value → editor push, the editor → page listener, the debounces and the
// unmount flush live in `lib/editor/lexical/plugins/composer-sync.ts`, where
// the Angular editor calls them too (5.0 port, A7).

export function ComposerSyncPlugin({
  value,
  onContentChange,
  onPersistDraft,
  suspendSync = false,
}: ComposerSyncPluginProps): null {
  const [editor] = useLexicalComposerContext()

  // The last `value` pushed into the editor and the two debounce timers.
  const stateRef = useRef(createComposerSyncState())
  // The latest emitter, for the unmount flush below.
  const onPersistDraftRef = useRef(onPersistDraft)
  useEffect(() => {
    onPersistDraftRef.current = onPersistDraft
  }, [onPersistDraft])

  // value → editor (controlled). Runs only when `value` actually changes, which
  // happens on external events only — typing does not touch `value`.
  useEffect(() => {
    if (suspendSync) return
    syncComposerValue(editor, stateRef.current, value, {
      transformers: COMPOSER_TRANSFORMERS,
      onContentChange,
    })
  }, [editor, value, suspendSync, onContentChange])

  // editor → page. Reports content presence (cheap text read) and, separately,
  // a debounced draft markdown. Never writes `value` back.
  useEffect(() => {
    return registerComposerSync(editor, stateRef.current, {
      transformers: COMPOSER_TRANSFORMERS,
      onContentChange,
      onPersistDraft,
    })
  }, [editor, onContentChange, onPersistDraft])

  // On unmount: drop the presence report, but FLUSH a pending draft rather
  // than drop it. The composer can be taken away mid-sentence (the operator's
  // last seat released, #671), and the words typed in the last debounce window
  // live only in this editor; the saved draft is what a remounted composer is
  // seeded from.
  useEffect(() => {
    const state = stateRef.current
    return () => {
      flushComposerSync(editor, state, {
        transformers: COMPOSER_TRANSFORMERS,
        getOnPersistDraft: () => onPersistDraftRef.current,
      })
    }
  }, [editor])

  return null
}

export default ComposerSyncPlugin
