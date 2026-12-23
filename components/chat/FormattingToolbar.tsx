'use client'

import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef } from 'react'
import { Icon } from '@/components/ui/icon'
import { Tooltip } from '@/components/ui/Tooltip'
import { useRoleplayTemplatesQuery } from '@/lib/hooks/use-profiles'
import type { LexicalEditor } from 'lexical'
import type { TemplateDelimiter, NarrationDelimiters } from '@/lib/schemas/template.types'
import {
  MARKDOWN_FORMATS,
  getDelimiterTooltip,
  type MarkdownFormatConfig,
} from '@/lib/chat/annotations'
import {
  codeSource,
  delimitSource,
  formatEditor,
  formatSource,
  indentSource,
  markdownButtonName,
  markStrandedDividers,
  registerCodeBlockWatch,
  sourceState,
  toggleEditorCode,
  toolbarDelimiters,
  type RoleplayTemplateWithDelimiters,
} from '@/lib/editor/formatting-toolbar'
import {
  APPLY_DELIMITER_COMMAND,
  INDENT_LIST_ITEM_COMMAND,
  OUTDENT_LIST_ITEM_COMMAND,
} from '@/components/chat/lexical/plugins/FormattingCommandPlugin'
import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode'
import type { CharProfile } from '@/lib/char-insert/types'
import { CharPickerPanel } from '@/components/chat/char-insert/CharPickerPanel'

interface FormattingToolbarProps {
  roleplayTemplateId?: string | null
  /** Lexical editor instance for dispatching formatting commands */
  editor: LexicalEditor
  disabled?: boolean
  /** Whether source editing mode is active */
  showSource?: boolean
  /** Ref to the source textarea (needed for source mode formatting) */
  sourceTextareaRef?: React.RefObject<HTMLTextAreaElement | null>
  /** Callback to update parent input state (needed for source mode) */
  setInput?: (value: string) => void
  /** Callback to toggle source editing mode */
  onToggleSource?: () => void
  /** Whether the read-only reading view is showing; formatting buttons are disabled while it is */
  showRead?: boolean
  /** Callback to toggle the reading view (Document Mode); no Read button without it */
  onToggleRead?: () => void
  /** Narration delimiters from the active roleplay template */
  narrationDelimiters?: NarrationDelimiters | null
}

interface CharPickerToolbarButtonProps {
  /** Which dataset the popover serves — emoji or Unicode. */
  profile: CharProfile
  /** The button's label, e.g. `☺` or `Ω`. */
  glyph: string
  title: string
  ariaLabel: string
  /** Editor the pick is inserted into. */
  editor: LexicalEditor
  disabled: boolean
  /** The toolbar-wide mousedown guard that keeps focus in the editor. */
  onMouseDown: (e: React.MouseEvent) => void
}

/**
 * One toolbar button plus its `CharPickerPanel` popover. Each instance is its
 * own `qt-formatting-toolbar-anchor` so the popover anchors under its own
 * button rather than under its sibling's. Both share
 * `qt-formatting-button-emoji`: that class does nothing emoji-specific — it
 * sizes a GLYPH label the way the arrow-glyph buttons are sized, which is
 * exactly what Ω needs too. Renaming it to something neutral would be a `qt-*`
 * change that every theme styling it must follow, for no rendered difference.
 */
function CharPickerToolbarButton({
  profile,
  glyph,
  title,
  ariaLabel,
  editor,
  disabled,
  onMouseDown,
}: CharPickerToolbarButtonProps) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  return (
    <div className="qt-formatting-toolbar-anchor">
      <Tooltip content={title}>
        <button
          ref={buttonRef}
          type="button"
          onMouseDown={onMouseDown}
          onClick={() => setOpen((o) => !o)}
          disabled={disabled}
          className={`qt-formatting-button qt-formatting-button-emoji${open ? ' qt-formatting-button-active' : ''}`}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          {glyph}
        </button>
      </Tooltip>
      {open && (
        <CharPickerPanel
          profile={profile}
          onClose={() => setOpen(false)}
          editor={editor}
          toggleRef={buttonRef}
        />
      )}
    </div>
  )
}

/**
 * Formatting toolbar for document editing mode.
 *
 * Displays Markdown formatting buttons (bold, italic, headers, lists)
 * and roleplay delimiter buttons based on the active template.
 * Dispatches Lexical commands for formatting.
 */
export default function FormattingToolbar({
  roleplayTemplateId,
  editor,
  disabled = false,
  showSource = false,
  sourceTextareaRef,
  setInput,
  onToggleSource,
  showRead = false,
  onToggleRead,
  narrationDelimiters,
}: FormattingToolbarProps) {
  // The view toggles stay live in the reading view; everything that edits does not.
  const editingDisabled = disabled || showRead
  // The chat's template, read from the shared template list (which carries
  // the delimiter fields), so every toolbar shares one cached read.
  const selectTemplate = useCallback(
    (rows: RoleplayTemplateWithDelimiters[]) => rows.find((t) => t.id === roleplayTemplateId) ?? null,
    [roleplayTemplateId],
  )
  const { data: templateData, isLoading: loadingTemplate } = useRoleplayTemplatesQuery<
    RoleplayTemplateWithDelimiters,
    RoleplayTemplateWithDelimiters | null
  >({ enabled: !!roleplayTemplateId, select: selectTemplate })
  const template = roleplayTemplateId ? templateData ?? null : null
  const [inCodeBlock, setInCodeBlock] = useState(false)

  // Track whether the cursor is inside a code block
  useEffect(() => {
    return registerCodeBlockWatch(editor, setInCodeBlock)
  }, [editor])

  // ── Source mode textarea helpers ──────────────────────────────────

  /** Replace textarea value, update parent state, and set cursor position */
  const sourceApply = useCallback(
    (textarea: HTMLTextAreaElement, newValue: string, cursorPos: number) => {
      textarea.value = newValue
      setInput?.(newValue)
      // Restore cursor after React re-render
      requestAnimationFrame(() => {
        textarea.selectionStart = textarea.selectionEnd = cursorPos
        textarea.focus()
      })
    },
    [setInput],
  )

  // ── Handler functions ───────────────────────────────────────────

  // Handle Markdown format button click — dispatch Lexical commands
  // Uses editor.update() to ensure selection context is available
  const handleMarkdownClick = useCallback(
    (format: MarkdownFormatConfig) => {
      // Source mode: manipulate textarea directly
      if (showSource && sourceTextareaRef?.current) {
        const textarea = sourceTextareaRef.current
        const result = formatSource(sourceState(textarea), format.type)
        if (result) sourceApply(textarea, result.value, result.cursor)
        return
      }

      // Rich text mode: dispatch Lexical commands
      formatEditor(editor, format.type)
      editor.focus()
    },
    [editor, showSource, sourceTextareaRef, sourceApply]
  )

  // Handle code block toggle
  const handleCodeBlockClick = useCallback(() => {
    // Source mode: toggle inline backticks or insert fenced code block
    if (showSource && sourceTextareaRef?.current) {
      const textarea = sourceTextareaRef.current
      const result = codeSource(sourceState(textarea))
      sourceApply(textarea, result.value, result.cursor)
      return
    }

    // Rich text mode
    toggleEditorCode(editor)
    editor.focus()
  }, [editor, showSource, sourceTextareaRef, sourceApply])

  // Handle list indent / outdent. Both surfaces confine the change to list
  // items: Markdown can't represent an indented paragraph, so indenting one
  // would look right until the next save quietly dropped it.
  const handleIndentClick = useCallback(
    (direction: 'indent' | 'outdent') => {
      // Source mode: shift the selected lines in the textarea directly
      if (showSource && sourceTextareaRef?.current) {
        const textarea = sourceTextareaRef.current
        const result = indentSource(sourceState(textarea), direction)
        sourceApply(textarea, result.value, result.cursor)
        return
      }

      // Rich text mode: the command handler no-ops outside a list
      editor.dispatchCommand(
        direction === 'indent' ? INDENT_LIST_ITEM_COMMAND : OUTDENT_LIST_ITEM_COMMAND,
        undefined,
      )
      editor.focus()
    },
    [editor, showSource, sourceTextareaRef, sourceApply],
  )

  // Prevent toolbar buttons from stealing focus/selection from the editor
  const preventFocusLoss = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
  }, [])

  // Handle delimiter button click. Both editing surfaces route through the same
  // pure transforms (lib/chat/text-transforms): source mode applies the result
  // to the textarea; rich-text mode dispatches APPLY_DELIMITER_COMMAND, whose
  // handler runs the very same transforms inside the Lexical editor.
  const handleDelimiterClick = useCallback(
    (delimiter: TemplateDelimiter) => {
      // Source mode: apply the matching transform to the textarea by kind.
      if (showSource && sourceTextareaRef?.current) {
        const textarea = sourceTextareaRef.current
        const result = delimitSource(sourceState(textarea), delimiter)
        sourceApply(textarea, result.value, result.cursor)
        return
      }

      // Rich text mode: a single dispatch; the command handler dispatches by kind.
      editor.dispatchCommand(APPLY_DELIMITER_COMMAND, delimiter)
      editor.focus()
    },
    [editor, showSource, sourceTextareaRef, sourceApply]
  )

  // Build the narration button from delimiters, and filter out any template
  // delimiter buttons whose delimiters match the narration delimiters
  const allDelimiters = useMemo(
    () => toolbarDelimiters(narrationDelimiters, template?.delimiters),
    [narrationDelimiters, template],
  )
  const hasDelimiters = !loadingTemplate && allDelimiters.length > 0

  const toolbarRef = useRef<HTMLDivElement>(null)
  // Re-mark after every render (the button set changes with the template) and
  // whenever the toolbar's width changes (a narrow editor, a resized dialog).
  useLayoutEffect(() => {
    if (toolbarRef.current) markStrandedDividers(toolbarRef.current)
  })
  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => markStrandedDividers(toolbar))
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="qt-formatting-toolbar" ref={toolbarRef}>
      {/* Markdown buttons - always shown */}
      <div className="qt-formatting-toolbar-section">
        {MARKDOWN_FORMATS.filter(
          (format) => !(format.type === 'bold' && template?.markdownAsterisks === false),
        ).map((format) => (
          <Tooltip key={format.type} content={format.tooltip}>
            <button
              type="button"
              onMouseDown={preventFocusLoss}
              onClick={() => handleMarkdownClick(format)}
              disabled={editingDisabled}
              className={`qt-formatting-button qt-formatting-button-${format.type}`}
              aria-label={markdownButtonName(format)}
            >
              {format.label}
            </button>
          </Tooltip>
        ))}
        <Tooltip content="Outdent list item (Shift+Tab)">
          <button
            type="button"
            onMouseDown={preventFocusLoss}
            onClick={() => handleIndentClick('outdent')}
            disabled={editingDisabled}
            className="qt-formatting-button qt-formatting-button-outdent"
            aria-label="Outdent list item"
          >
            {'⇤'}
          </button>
        </Tooltip>
        <Tooltip content="Indent list item (Tab)">
          <button
            type="button"
            onMouseDown={preventFocusLoss}
            onClick={() => handleIndentClick('indent')}
            disabled={editingDisabled}
            className="qt-formatting-button qt-formatting-button-indent"
            aria-label="Indent list item"
          >
            {'⇥'}
          </button>
        </Tooltip>
        <Tooltip content={inCodeBlock ? 'End code block' : 'Insert code block'}>
          <button
            type="button"
            onMouseDown={preventFocusLoss}
            onClick={handleCodeBlockClick}
            disabled={editingDisabled}
            className={`qt-formatting-button qt-formatting-button-code-block${inCodeBlock ? ' qt-formatting-button-active' : ''}`}
            aria-label="Code block"
            aria-pressed={inCodeBlock}
          >
            {inCodeBlock ? '/CODE' : 'CODE'}
          </button>
        </Tooltip>
      </div>

      {/* RP template buttons - only shown when template has delimiters */}
      {hasDelimiters && (
        <>
          <div className="qt-formatting-toolbar-divider" />
          <div className="qt-formatting-toolbar-section">
            {allDelimiters.map((delimiter, index) => (
              <Tooltip key={`${delimiter.buttonName}-${index}`} content={getDelimiterTooltip(delimiter)}>
                <button
                  type="button"
                  onMouseDown={preventFocusLoss}
                  onClick={() => handleDelimiterClick(delimiter)}
                  disabled={editingDisabled}
                  className="qt-rp-annotation-button"
                >
                  {delimiter.buttonName}
                </button>
              </Tooltip>
            ))}
          </div>
        </>
      )}

      {/* Emoji and symbol pickers — their own sections, after the RP
          delimiters. NEITHER is gated by its composer setting: those flags
          govern the automatic `:` / `\` triggers, which are the part that can
          surprise. An explicit button press never can. */}
      <div className="qt-formatting-toolbar-divider" />
      <CharPickerToolbarButton
        profile={EMOJI_PROFILE}
        glyph="☺"
        title="Insert emoji (or type `:` and a name)"
        ariaLabel="Insert emoji"
        editor={editor}
        disabled={editingDisabled}
        onMouseDown={preventFocusLoss}
      />
      <CharPickerToolbarButton
        profile={UNICODE_PROFILE}
        glyph="Ω"
        title="Insert a symbol (or type `\` and a name)"
        ariaLabel="Insert a symbol"
        editor={editor}
        disabled={editingDisabled}
        onMouseDown={preventFocusLoss}
      />

      {/* Source mode toggle - always at the end, beside the pickers with no
          divider of its own */}
      {onToggleSource && (
        <>
          <div className="qt-formatting-toolbar-section">
            <Tooltip content={showSource ? 'Switch to rich text editor' : 'Edit markdown source'}>
              <button
                type="button"
                onMouseDown={preventFocusLoss}
                onClick={onToggleSource}
                disabled={disabled}
                className={`qt-formatting-button qt-formatting-button-source ${showSource ? 'qt-formatting-button-active' : ''}`}
                aria-label={showSource ? 'Switch to rich text editor' : 'Edit markdown source'}
                aria-pressed={showSource}
              >
                {showSource ? (
                  // Rich text icon when source mode is active
                  <Icon name="pencil" className="w-4 h-4" />
                ) : (
                  // Code/source icon when in rich text mode
                  <Icon name="code" className="w-4 h-4" />
                )}
              </button>
            </Tooltip>
            {onToggleRead && (
              <Tooltip content={showRead ? 'Leave the reading view' : 'Read the document as it will look'}>
                <button
                  type="button"
                  onMouseDown={preventFocusLoss}
                  onClick={onToggleRead}
                  disabled={disabled}
                  className={`qt-formatting-button qt-formatting-button-read ${showRead ? 'qt-formatting-button-active' : ''}`}
                  aria-label="Read"
                  aria-pressed={showRead}
                >
                  <Icon name="eye" className="w-4 h-4" />
                </button>
              </Tooltip>
            )}
          </div>
        </>
      )}
    </div>
  )
}
