'use client'

import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef } from 'react'
import { Icon } from '@/components/ui/icon'
import { Tooltip } from '@/components/ui/Tooltip'
import { useRoleplayTemplatesQuery } from '@/lib/hooks/use-profiles'
import type { LexicalEditor } from 'lexical'
import { FORMAT_TEXT_COMMAND, $getSelection, $isRangeSelection, $createTextNode, $createParagraphNode, $getRoot } from 'lexical'
import { $isCodeNode, $createCodeNode } from '@lexical/code'
import { $setBlocksType } from '@lexical/selection'
import type { TemplateDelimiter, NarrationDelimiters } from '@/lib/schemas/template.types'
import {
  MARKDOWN_FORMATS,
  getDelimiterTooltip,
  delimiterToPrefixSuffix,
  type MarkdownFormatConfig,
} from '@/lib/chat/annotations'
import { toggleWrap, toggleLinePrefix, insertTagPrefix } from '@/lib/chat/text-transforms'
import {
  INSERT_HEADING_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
  APPLY_DELIMITER_COMMAND,
  INDENT_LIST_ITEM_COMMAND,
  OUTDENT_LIST_ITEM_COMMAND,
} from '@/components/chat/lexical/plugins/FormattingCommandPlugin'
import {
  detectListIndentUnit,
  indentSourceLines,
  outdentSourceLines,
} from '@/components/chat/lexical/transformers/list-indentation'
import { type HeadingTagType, $createQuoteNode } from '@lexical/rich-text'
import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode'
import type { CharProfile } from '@/lib/char-insert/types'
import { CharPickerPanel } from '@/components/chat/char-insert/CharPickerPanel'

interface RoleplayTemplateWithDelimiters {
  id: string
  name: string
  description: string | null
  isBuiltIn: boolean
  delimiters?: TemplateDelimiter[]
  /** `false` ⇒ `**` means nothing in this template, so Bold is withheld. */
  markdownAsterisks?: boolean
}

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
 * Accessible name for a Markdown button: the tooltip's plain words ("Bold"),
 * keeping the visible glyph when the words don't already contain it
 * ("Heading 4 (H4)") so a voice-control user can say what they see (2.5.3).
 */
function markdownButtonName(format: { label: string; tooltip: string }): string {
  const { label, tooltip } = format
  return /^[A-Za-z0-9]+$/.test(label) && !tooltip.toLowerCase().includes(label.toLowerCase())
    ? `${tooltip} (${label})`
    : tooltip
}

/**
 * Formatting toolbar for document editing mode.
 *
 * Displays Markdown formatting buttons (bold, italic, headers, lists)
 * and roleplay delimiter buttons based on the active template.
 * Dispatches Lexical commands for formatting.
 */
/**
 * Hide a toolbar divider that has no group beside it on its own row.
 *
 * The toolbar's sections are `display: contents`, so every button wraps in one
 * flow, and a divider can land at the start or end of a wrapped row, where it
 * separates nothing. A divider stays visible only when the item before it and
 * the item after it share its row. It is hidden with `visibility` (via
 * `data-wrapped`), never `display`, so hiding one cannot reflow the toolbar and
 * change the answer.
 */
function markStrandedDividers(toolbar: HTMLElement) {
  const items: HTMLElement[] = []
  for (const child of Array.from(toolbar.children) as HTMLElement[]) {
    if (child.classList.contains('qt-formatting-toolbar-section')) {
      items.push(...(Array.from(child.children) as HTMLElement[]))
    } else {
      items.push(child)
    }
  }
  const rowOf = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return Math.round(r.top + r.height / 2)
  }
  items.forEach((item, i) => {
    if (!item.classList.contains('qt-formatting-toolbar-divider')) return
    const prev = items[i - 1]
    const next = items[i + 1]
    const row = rowOf(item)
    const stranded = !prev || !next || Math.abs(rowOf(prev) - row) > 2 || Math.abs(rowOf(next) - row) > 2
    if (stranded) item.dataset.wrapped = 'true'
    else delete item.dataset.wrapped
  })
}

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
    return editor.registerUpdateListener(({ editorState }) => {
      editorState.read(() => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) {
          setInCodeBlock(false)
          return
        }
        const anchorNode = selection.anchor.getNode()
        const parent = anchorNode.getParent()
        setInCodeBlock(parent !== null && $isCodeNode(parent))
      })
    })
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

  /** Toggle wrap/unwrap of prefix+suffix around the current selection in the textarea */
  const sourceToggleWrap = useCallback(
    (textarea: HTMLTextAreaElement, prefix: string, suffix: string) => {
      const { value, cursor } = toggleWrap(
        { value: textarea.value, start: textarea.selectionStart, end: textarea.selectionEnd },
        prefix,
        suffix,
      )
      sourceApply(textarea, value, cursor)
    },
    [sourceApply],
  )

  /** Prefix each line in the selection (or the current line) with a string */
  const sourcePrefixLines = useCallback(
    (textarea: HTMLTextAreaElement, linePrefix: string) => {
      const { selectionStart: start, selectionEnd: end, value } = textarea

      // Expand selection to full lines
      const lineStart = value.lastIndexOf('\n', start - 1) + 1
      const lineEnd = value.indexOf('\n', end)
      const actualEnd = lineEnd === -1 ? value.length : lineEnd

      const lines = value.slice(lineStart, actualEnd).split('\n')
      const prefixed = lines.map((line) => `${linePrefix}${line}`).join('\n')
      const newValue = value.slice(0, lineStart) + prefixed + value.slice(actualEnd)
      sourceApply(textarea, newValue, lineStart + prefixed.length)
    },
    [sourceApply],
  )

  // ── Handler functions ───────────────────────────────────────────

  // Handle Markdown format button click — dispatch Lexical commands
  // Uses editor.update() to ensure selection context is available
  const handleMarkdownClick = useCallback(
    (format: MarkdownFormatConfig) => {
      // Source mode: manipulate textarea directly
      if (showSource && sourceTextareaRef?.current) {
        const textarea = sourceTextareaRef.current
        switch (format.type) {
          case 'bold':
            sourceToggleWrap(textarea, '**', '**')
            break
          case 'italic':
            sourceToggleWrap(textarea, '_', '_')
            break
          case 'h1':
          case 'h2':
          case 'h3':
          case 'h4':
          case 'h5':
          case 'h6': {
            const level = parseInt(format.type.slice(1))
            const hashes = '#'.repeat(level) + ' '
            sourcePrefixLines(textarea, hashes)
            break
          }
          case 'ul':
            sourcePrefixLines(textarea, '- ')
            break
          case 'ol':
            sourcePrefixLines(textarea, '1. ')
            break
          case 'blockquote':
            sourcePrefixLines(textarea, '> ')
            break
        }
        return
      }

      // Rich text mode: dispatch Lexical commands
      editor.update(() => {
        let selection = $getSelection()
        if (!$isRangeSelection(selection)) {
          const root = $getRoot()
          const firstChild = root.getFirstChild()
          if (firstChild) {
            firstChild.selectEnd()
            selection = $getSelection()
          }
          if (!$isRangeSelection(selection)) return
        }

        switch (format.type) {
          case 'bold':
            editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'bold')
            break
          case 'italic':
            editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'italic')
            break
          case 'h1':
          case 'h2':
          case 'h3':
          case 'h4':
          case 'h5':
          case 'h6':
            editor.dispatchCommand(INSERT_HEADING_COMMAND, format.type as HeadingTagType)
            break
          case 'ul':
            editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)
            break
          case 'ol':
            editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)
            break
          case 'blockquote':
            $setBlocksType(selection, () => $createQuoteNode())
            break
        }
      })
      editor.focus()
    },
    [editor, showSource, sourceTextareaRef, sourceToggleWrap, sourcePrefixLines]
  )

  // Handle code block toggle
  const handleCodeBlockClick = useCallback(() => {
    // Source mode: toggle inline backticks or insert fenced code block
    if (showSource && sourceTextareaRef?.current) {
      const textarea = sourceTextareaRef.current
      const { selectionStart: start, selectionEnd: end, value } = textarea
      const selected = value.slice(start, end)

      if (selected) {
        // Toggle inline code backticks on selection
        sourceToggleWrap(textarea, '`', '`')
      } else {
        // Insert fenced code block
        const before = value.slice(0, start)
        const after = value.slice(end)
        const needsNewlineBefore = before.length > 0 && !before.endsWith('\n') ? '\n' : ''
        const needsNewlineAfter = after.length > 0 && !after.startsWith('\n') ? '\n' : ''
        const block = `${needsNewlineBefore}\`\`\`\n\n\`\`\`${needsNewlineAfter}`
        const newValue = before + block + after
        // Place cursor inside the code block (after opening ```)
        const cursorPos = before.length + needsNewlineBefore.length + 4 // after ```\n
        sourceApply(textarea, newValue, cursorPos)
      }
      return
    }

    // Rich text mode
    editor.update(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return

      if (!selection.isCollapsed()) {
        editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'code')
        return
      }

      const anchorNode = selection.anchor.getNode()
      const codeBlock = anchorNode.getParent()

      if (codeBlock && $isCodeNode(codeBlock)) {
        const text = codeBlock.getTextContent()
        const paragraph = $createParagraphNode()
        if (text) {
          paragraph.append($createTextNode(text))
        }
        codeBlock.replace(paragraph)
        paragraph.selectEnd()
      } else {
        $setBlocksType(selection, () => $createCodeNode())
      }
    })
    editor.focus()
  }, [editor, showSource, sourceTextareaRef, sourceToggleWrap, sourceApply])

  // Handle list indent / outdent. Both surfaces confine the change to list
  // items: Markdown can't represent an indented paragraph, so indenting one
  // would look right until the next save quietly dropped it.
  const handleIndentClick = useCallback(
    (direction: 'indent' | 'outdent') => {
      // Source mode: shift the selected lines in the textarea directly
      if (showSource && sourceTextareaRef?.current) {
        const textarea = sourceTextareaRef.current
        const state = {
          value: textarea.value,
          start: textarea.selectionStart,
          end: textarea.selectionEnd,
        }
        const unit = detectListIndentUnit(textarea.value)
        const result =
          direction === 'indent'
            ? indentSourceLines(state, unit)
            : outdentSourceLines(state, unit)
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
        const state = { value: textarea.value, start: textarea.selectionStart, end: textarea.selectionEnd }
        let result
        if (delimiter.kind === 'linePrefix') {
          result = toggleLinePrefix(state, delimiter.marker)
        } else if (delimiter.kind === 'tagPrefix') {
          result = insertTagPrefix(state, delimiter.open, delimiter.close)
        } else {
          const { prefix, suffix } = delimiterToPrefixSuffix(delimiter)
          result = toggleWrap(state, prefix, suffix)
        }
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
  const { narrationButton, filteredDelimiters } = useMemo(() => {
    if (!narrationDelimiters) {
      return {
        narrationButton: null,
        filteredDelimiters: template?.delimiters ?? [],
      }
    }

    const narPrefix = Array.isArray(narrationDelimiters) ? narrationDelimiters[0] : narrationDelimiters
    const narSuffix = Array.isArray(narrationDelimiters) ? narrationDelimiters[1] : narrationDelimiters

    const btn: TemplateDelimiter = {
      kind: 'wrap',
      name: 'Narration',
      buttonName: 'Nar',
      delimiters: narrationDelimiters,
      style: 'qt-chat-narration',
    }

    // Remove any template delimiter whose delimiters match the narration delimiters
    const filtered = (template?.delimiters ?? []).filter((d) => {
      const { prefix, suffix } = delimiterToPrefixSuffix(d)
      return prefix !== narPrefix || suffix !== narSuffix
    })

    return { narrationButton: btn, filteredDelimiters: filtered }
  }, [narrationDelimiters, template])

  const allDelimiters = narrationButton
    ? [narrationButton, ...filteredDelimiters]
    : filteredDelimiters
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
