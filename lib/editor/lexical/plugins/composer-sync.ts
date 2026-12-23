/**
 * Composer sync
 *
 * Decoupled bridge between the chat composer's Lexical editor and the page
 * around it. Unlike the Markdown bridge (`./markdown-bridge`, which the
 * Scriptorium document editor and the standalone markdown editor use, and
 * which pushes the full markdown string into parent state on every keystroke),
 * this keeps the live text *inside* the editor and reports only:
 *
 * - `onContentChange(hasContent)` — a debounced boolean so the Send button can
 *   enable/disable.
 * - `onPersistDraft(markdown)` — a debounced full-markdown emit used purely for
 *   draft persistence.
 *
 * The editor is *controlled* for EXTERNAL writes only (`value`): draft restore,
 * resend-into-composer, and post-send clear are pushed into the editor by
 * {@link syncComposerValue}. Because the editor does not write back to `value`
 * on keystrokes, this `value → editor` sync is free of a feedback loop.
 *
 * Framework-free (5.0 port, A7): React's `ComposerSyncPlugin` goes through
 * the functions here, sharing one {@link ComposerSyncState}. The Angular
 * editor (`qt-rich-editor`) does not call them: it loads a new `value`
 * itself, reports each edit through `changed`, and its host reads
 * `getMarkdown()` when it saves a draft, which is safe from the host's own
 * destroy hook.
 *
 * @module lib/editor/lexical/plugins/composer-sync
 */

import { $getRoot, type LexicalEditor } from 'lexical'
import type { Transformer } from '@lexical/markdown'
import { $exportMarkdownWith, $importMarkdownWith } from '@/lib/editor/lexical/markdown-bridge'

const PRESERVED_EXPORT_CHARS = ['*', '_', '`', '~']

/** What one mounted composer's three calls share. */
export interface ComposerSyncState {
  /** Last `value` pushed into the editor, so it is rewritten only on real changes. */
  lastSynced: string | null
  contentTimer: ReturnType<typeof setTimeout> | null
  draftTimer: ReturnType<typeof setTimeout> | null
}

export function createComposerSyncState(): ComposerSyncState {
  return { lastSynced: null, contentTimer: null, draftTimer: null }
}

/** The editor's text as the draft markdown. */
function readDraftMarkdown(editor: LexicalEditor, transformers: Transformer[]): string {
  let markdown = ''
  editor.getEditorState().read(() => {
    markdown = $exportMarkdownWith(editor, PRESERVED_EXPORT_CHARS, transformers)
  })
  return markdown
}

/** Fast debounce for the Send-button presence flag (~1 frame batch). */
const CONTENT_DEBOUNCE_MS = 100
/** Slower debounce for draft serialization + persistence. */
const DRAFT_DEBOUNCE_MS = 800

export interface ComposerValueSyncOptions {
  /** The editor's Markdown transformer set (its own document-reference node bound in). */
  transformers: Transformer[]
  /** Report of whether `value` holds non-blank text; called once, synchronously. */
  onContentChange: (hasContent: boolean) => void
}

/**
 * value → editor (controlled). Call when `value` actually changes, which
 * happens on external events only — typing does not touch `value`. Not to be
 * called while the source (raw Markdown) textarea owns the text.
 */
export function syncComposerValue(
  editor: LexicalEditor,
  state: ComposerSyncState,
  value: string,
  { transformers, onContentChange }: ComposerValueSyncOptions,
): void {
  if (state.lastSynced === value) {
    onContentChange(!!value.trim())
    return
  }
  state.lastSynced = value
  editor.update(
    () => {
      $getRoot().clear()
      if (value) {
        $importMarkdownWith(editor, value, transformers)
      }
    },
    { tag: 'external-sync' },
  )
  onContentChange(!!value.trim())
}

export interface ComposerSyncOptions {
  /** The editor's Markdown transformer set (its own document-reference node bound in). */
  transformers: Transformer[]
  /** Debounced report of whether the editor currently holds non-blank text. */
  onContentChange: (hasContent: boolean) => void
  /** Debounced full-markdown emit for draft persistence. */
  onPersistDraft?: (markdown: string) => void
}

/**
 * editor → page. Reports content presence (cheap text read) and, separately,
 * a debounced draft markdown. Never writes `value` back. Returns the
 * unregister, which leaves pending timers alone ({@link flushComposerSync}
 * settles them). The callbacks are read as passed: register again when one
 * changes.
 */
export function registerComposerSync(
  editor: LexicalEditor,
  state: ComposerSyncState,
  { transformers, onContentChange, onPersistDraft }: ComposerSyncOptions,
): () => void {
  return editor.registerUpdateListener(({ editorState, tags }) => {
    // Skip our own value → editor pushes.
    if (tags.has('external-sync')) return

    let hasContent = false
    editorState.read(() => {
      hasContent = $getRoot().getTextContent().trim().length > 0
    })

    if (state.contentTimer) clearTimeout(state.contentTimer)
    state.contentTimer = setTimeout(() => {
      onContentChange(hasContent)
    }, CONTENT_DEBOUNCE_MS)

    if (onPersistDraft) {
      if (state.draftTimer) clearTimeout(state.draftTimer)
      state.draftTimer = setTimeout(() => {
        state.draftTimer = null
        onPersistDraft(readDraftMarkdown(editor, transformers))
      }, DRAFT_DEBOUNCE_MS)
    }
  })
}

export interface ComposerSyncFlushOptions {
  /** The editor's Markdown transformer set (its own document-reference node bound in). */
  transformers: Transformer[]
  /** The latest draft emitter, read at the flush. */
  getOnPersistDraft: () => ((markdown: string) => void) | undefined
}

/**
 * When the composer goes away: drop the presence report, but FLUSH a pending
 * draft rather than drop it. The composer can be taken away mid-sentence (the
 * operator's last seat released, #671), and the words typed in the last
 * debounce window live only in this editor; the saved draft is what a
 * remounted composer is seeded from.
 */
export function flushComposerSync(
  editor: LexicalEditor,
  state: ComposerSyncState,
  { transformers, getOnPersistDraft }: ComposerSyncFlushOptions,
): void {
  if (state.contentTimer) clearTimeout(state.contentTimer)
  if (state.draftTimer) {
    clearTimeout(state.draftTimer)
    state.draftTimer = null
    getOnPersistDraft()?.(readDraftMarkdown(editor, transformers))
  }
}
