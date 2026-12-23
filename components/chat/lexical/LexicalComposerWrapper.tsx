'use client'

/**
 * Lexical Composer Wrapper
 *
 * Top-level component that wires together a Lexical editor with all the
 * plugins required for the chat composer. Exposes a ComposerEditorHandle
 * via forwardRef so the parent can imperatively focus, read markdown, etc.
 *
 * @module components/chat/lexical/LexicalComposerWrapper
 */

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useMemo,
} from 'react'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { useTouchReturn } from '@/components/providers/touch-return-provider'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin'
import { ListPlugin } from '@lexical/react/LexicalListPlugin'
import { CheckListPlugin } from '@lexical/react/LexicalCheckListPlugin'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'

import { composerTheme } from './theme'
import { COMPOSER_NODES } from './nodes'
import { offerCaret } from '@/lib/ui/composer-caret'
import type { ComposerEditorHandle } from './types'
import { useMarkdownBridge, COMPOSER_TRANSFORMERS } from './plugins/MarkdownBridgePlugin'
import { ComposerSyncPlugin } from './plugins/ComposerSyncPlugin'
import KeyboardPlugin, { type ComposerSubmitOptions } from './plugins/KeyboardPlugin'
import { ImagePastePlugin } from './plugins/ImagePastePlugin'
import {
  ExternalControlPlugin,
  type ExternalControlHandle,
} from './plugins/ExternalControlPlugin'
import { FormattingCommandPlugin } from './plugins/FormattingCommandPlugin'
import { SmartTypographyPlugin } from './plugins/SmartTypographyPlugin'
import { TextReplacementPlugin } from './plugins/TextReplacementPlugin'
import { PunctuationLintPlugin } from './plugins/PunctuationLintPlugin'
import { CharTypeaheadPlugin } from './plugins/CharTypeaheadPlugin'
import { MentionTypeaheadPlugin } from './plugins/MentionTypeaheadPlugin'
import { SlashCommandPlugin } from './plugins/SlashCommandPlugin'
import { DocReferenceTypeaheadPlugin } from './plugins/DocReferenceTypeaheadPlugin'
import type { SlashCommandContext } from './slash-commands/context'
import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode'

interface LexicalComposerWrapperProps {
  /**
   * External markdown value. Updated only by external events (draft restore,
   * resend, post-send clear) — NOT on keystrokes. The editor owns the live
   * text; read it via the handle's `getMarkdown()` for sending.
   */
  input: string
  /** Debounced report of whether the editor holds non-blank text. */
  onContentChange: (hasContent: boolean) => void
  /** Debounced full-markdown emit for draft persistence (no parent re-render). */
  onPersistDraft?: (markdown: string) => void
  /** Callback to submit the message (`establishedFact` from the Cmd/Ctrl+Shift+Enter shortcut) */
  onSubmit: (opts?: ComposerSubmitOptions) => void
  /** Callback when an image is pasted */
  onImagePaste: (file: File) => Promise<void>
  /** Whether document editing mode is enabled */
  documentEditingMode: boolean
  /** Whether the editor is disabled */
  disabled: boolean
  /** Placeholder text */
  placeholder: string
  /**
   * When true (source/raw-markdown mode), the hidden editor is not driven from
   * `input`; the composer re-syncs it on toggle-out via the editor handle.
   */
  suspendSync?: boolean
  /** Character ids the `@` typeahead lists first — the current chat's cast. */
  mentionPriorityCharacterIds?: readonly string[]
  /**
   * What the `/` command menu runs. Omit (or null) and there is no menu — the
   * plugin also stays unmounted while the `composerSlashCommands` setting is off.
   */
  slashCommands?: SlashCommandContext | null
  /**
   * The chat's template leaves narration unmarked and quotes its dialogue
   * (`isProseTemplate`): the punctuation plugin previews narration and asides
   * and flags a draft with no dialogue.
   */
  proseMode?: boolean
}

/**
 * Inner component that has access to the Lexical composer context.
 * This is needed because useMarkdownBridge requires the context.
 */
const ComposerPlugins = forwardRef<
  ComposerEditorHandle,
  LexicalComposerWrapperProps
>(function ComposerPlugins(
  {
    input,
    onContentChange,
    onPersistDraft,
    onSubmit,
    onImagePaste,
    documentEditingMode,
    disabled,
    placeholder,
    suspendSync,
    mentionPriorityCharacterIds,
    slashCommands,
    proseMode,
  },
  ref,
) {
  const [editor] = useLexicalComposerContext()
  const controlRef = useRef<ExternalControlHandle>(null)
  const { getMarkdown, setMarkdown } = useMarkdownBridge()
  const { data: chatSettings } = useChatSettingsQuery()
  const spellCheck = chatSettings?.composerSpellcheck ?? true
  // This browser's choice for Return on a touch keyboard (a device setting).
  const { touchReturn } = useTouchReturn()

  // Expose the ComposerEditorHandle to parent
  useImperativeHandle(
    ref,
    () => ({
      offerCaret: (options?: FocusOptions) => {
        offerCaret(editor.getRootElement(), '.qt-chat-composer', options)
      },
      scrollIntoView: (options?: ScrollIntoViewOptions) =>
        controlRef.current?.scrollIntoView(options),
      getMarkdown,
      setMarkdown,
      prependText: (text: string) => controlRef.current?.prependText(text),
      getEditor: () => editor,
    }),
    [editor, getMarkdown, setMarkdown],
  )

  return (
    <>
      <RichTextPlugin
        contentEditable={
          <ContentEditable
            className="qt-chat-composer-input qt-lexical-contenteditable"
            aria-label="Message"
            aria-multiline
            aria-placeholder={placeholder}
            placeholder={
              <div className="qt-lexical-placeholder" aria-hidden="true">{placeholder}</div>
            }
            style={{ lineHeight: '1.5' }}
            spellCheck={spellCheck}
          />
        }
        ErrorBoundary={LexicalErrorBoundary}
      />
      <HistoryPlugin />
      <ListPlugin />
      <CheckListPlugin />
      <MarkdownShortcutPlugin transformers={COMPOSER_TRANSFORMERS} />
      <ComposerSyncPlugin
        value={input}
        onContentChange={onContentChange}
        onPersistDraft={onPersistDraft}
        suspendSync={suspendSync}
      />
      <KeyboardPlugin
        documentEditingMode={documentEditingMode}
        onSubmit={onSubmit}
        touchReturn={touchReturn}
      />
      <ImagePastePlugin onImagePaste={onImagePaste} />
      <ExternalControlPlugin controlRef={controlRef} />
      <FormattingCommandPlugin />
      {/* Above TextReplacementPlugin: `:` and ` ` are word-boundary triggers for
          both, and the character typeahead only swallows the keystroke when it
          actually commits. One mount per dataset profile. */}
      <CharTypeaheadPlugin profile={EMOJI_PROFILE} />
      <CharTypeaheadPlugin profile={UNICODE_PROFILE} />
      <MentionTypeaheadPlugin priorityCharacterIds={mentionPriorityCharacterIds} />
      {slashCommands && <SlashCommandPlugin context={slashCommands} />}
      {/* `#` and part of a file name: a chip pointing at a Scriptorium document. */}
      <DocReferenceTypeaheadPlugin />
      {/* Above TextReplacementPlugin: `.` is a trigger for both, and smart
          typography must resolve `...` before text replacement claims the word
          boundary. Registration order is load-bearing — see the interaction
          table in SmartTypographyPlugin. */}
      <SmartTypographyPlugin />
      <TextReplacementPlugin />
      {/* Read-only: paints warnings, never edits, so its order is immaterial. */}
      <PunctuationLintPlugin proseMode={proseMode} />
    </>
  )
})

/**
 * Lexical composer wrapper for the chat message input.
 *
 * Replaces the previous textarea-based input with a Lexical rich text
 * editor while maintaining the same external interface (markdown strings).
 */
export const LexicalComposerWrapper = forwardRef<
  ComposerEditorHandle,
  LexicalComposerWrapperProps
>(function LexicalComposerWrapper(props, ref) {
  const { disabled } = props

  const initialConfig = useMemo(
    () => ({
      namespace: 'ChatComposer',
      theme: composerTheme,
      nodes: COMPOSER_NODES,
      editable: !disabled,
      onError: (error: Error) => {
        console.error('[LexicalComposer] Editor error:', error)
      },
    }),
    // Only compute once on mount — editable state is updated via effect
    // eslint-disable-next-line react-hooks/exhaustive-deps -- LexicalComposer reads initialConfig only at mount; later disabled changes are applied by an effect
    [],
  )

  return (
    <LexicalComposer initialConfig={initialConfig}>
      <EditableSync disabled={disabled} />
      <ComposerPlugins ref={ref} {...props} />
    </LexicalComposer>
  )
})

/**
 * Syncs the editor's editable state with the disabled prop.
 * Separated to avoid re-creating the entire composer on disabled changes.
 */
function EditableSync({ disabled }: { disabled: boolean }) {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    editor.setEditable(!disabled)
  }, [editor, disabled])

  return null
}
