'use client'

/**
 * `EmojiField` — a plain text input that expects an emoji (a tag's emoji, a
 * group's or project's icon, an Inventory object's or Atlas entry's emoji),
 * with the Salon composer's `:shortcode:` typeahead attached.
 *
 * This is the second adapter over the character-insertion engine
 * (`lib/char-insert/`); the composer's `CharTypeaheadPlugin` is the first.
 * Every decision — where a trigger starts, which entries match, in what order,
 * what an exact shortcode is — is the engine's, under `EMOJI_PROFILE`. This
 * file asks the questions and applies the answers to an `<input>`:
 *
 *   - `:` plus two query characters opens the menu (ten rows, scrolling with
 *     the keyboard); ↑ / ↓ move, Enter or Tab pick, Escape closes and keeps
 *     the text. While the menu is open those keys stop here: Enter does not
 *     submit the form and Escape does not close a surrounding dialog.
 *   - Typing the closing `:` on an exact shortcode replaces `:smile:` with 😄
 *     at once, menu or no menu.
 *   - The index loads on the first trigger, not on mount; if it cannot load,
 *     the field is an ordinary text input.
 *   - Nothing fires during IME composition.
 *   - Always on: the `composerEmoji` setting governs the composer, not a
 *     field whose whole purpose is an emoji.
 *
 * The value is a draft (`useDraft`) committed on blur or Enter (menu closed),
 * never per keystroke. On commit a value that is exactly an open shortcode
 * with an exact match (`:smile`) is converted; anything else within
 * {@link GLYPH_EMOJI_MAX} is saved as typed (`★` and `A` are allowed). A value
 * over the cap is not saved, and the field says so.
 *
 * @module components/ui/emoji-field
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'

import { findTrigger } from '@/lib/char-insert/trigger'
import { findByAlias, searchChars } from '@/lib/char-insert/search'
import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import type { CharEntry, CharIndex } from '@/lib/char-insert/types'
import { recordRecent } from '@/components/chat/char-insert/recents-storage'
import { MenuPortal, typeaheadOptionId } from '@/components/chat/lexical/typeahead/MenuPortal'
import type { TypeaheadRow } from '@/components/chat/lexical/typeahead/types'
import { useDraft } from '@/lib/hooks/use-draft'
import { GLYPH_EMOJI_MAX } from '@/lib/schemas/glyph.types'

/** Rows visible at once; the menu scrolls with the keyboard beyond this. */
const MENU_LIMIT = 10

const PROFILE = EMOJI_PROFILE

export interface EmojiFieldProps {
  /** The stored emoji (`''` for none). */
  value: string
  /** Called on commit with the new value, `null` for empty. Not called when nothing changed. */
  onCommit: (value: string | null) => void
  id?: string
  placeholder?: string
  disabled?: boolean
  /** Classes for the input; defaults to `qt-input`. */
  className?: string
  'aria-label'?: string
  'aria-describedby'?: string
}

/** The open trigger the menu is answering. */
interface ActiveTrigger {
  start: number
  end: number
  query: string
}

/** The text up to the caret, or null while the caret is a range. */
function textBeforeCaret(input: HTMLInputElement): string | null {
  const { selectionStart, selectionEnd, value } = input
  if (selectionStart === null || selectionStart !== selectionEnd) return null
  return value.slice(0, selectionStart)
}

/**
 * The emoji a committed value becomes: exactly an open shortcode with an exact
 * match (`:smile`) is converted; anything else is left as typed.
 */
function convertWholeShortcode(index: CharIndex | null, value: string): string {
  if (!index) return value
  const match = findTrigger(value, PROFILE.trigger)
  if (!match || match.start !== 0 || match.closed || match.end !== value.length) return value
  return findByAlias(index, match.query, { caseSensitive: PROFILE.caseSensitiveAliases })?.char ?? value
}

export function EmojiField({
  value,
  onCommit,
  id,
  placeholder = '😀',
  disabled = false,
  className = 'qt-input',
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
}: Readonly<EmojiFieldProps>) {
  const reactId = useId()
  const listboxId = `${reactId}-emoji-listbox`
  const errorId = `${reactId}-emoji-limit`
  const [draft, setDraft] = useDraft(value)
  const [index, setIndex] = useState<CharIndex | null>(() => PROFILE.loader.getLoaded())
  const [trigger, setTrigger] = useState<ActiveTrigger | null>(null)
  const [highlight, setHighlight] = useState(0)
  const [overLimit, setOverLimit] = useState(false)
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null)

  const inputRef = useRef<HTMLInputElement>(null)
  const indexRef = useRef(index)
  const caretAfterRender = useRef<number | null>(null)

  useEffect(() => {
    indexRef.current = index
  }, [index])

  const rows = useMemo<CharEntry[]>(
    () => (index && trigger ? searchChars(index, trigger.query, MENU_LIMIT) : []),
    [index, trigger],
  )
  const open = trigger !== null && index !== null

  /** Put the caret where an edit left it, once React has written the value. */
  useLayoutEffect(() => {
    const caret = caretAfterRender.current
    if (caret === null) return
    caretAfterRender.current = null
    inputRef.current?.setSelectionRange(caret, caret)
  })

  /** Replace `[start, end)` of the input's text with an emoji, and remember it. */
  const insertAt = useCallback(
    (text: string, start: number, end: number, entry: CharEntry) => {
      const next = `${text.slice(0, start)}${entry.char}${text.slice(end)}`
      caretAfterRender.current = start + entry.char.length
      setDraft(next)
      setOverLimit(false)
      setTrigger(null)
      recordRecent(PROFILE, entry.char)
    },
    [setDraft],
  )

  /**
   * Act on the input as it stands, with the index in hand: open (or move)
   * the menu, commit a closed exact shortcode, or close.
   */
  const evaluateWith = useCallback(
    (input: HTMLInputElement, loaded: CharIndex) => {
      const before = textBeforeCaret(input)
      const match = before === null ? null : findTrigger(before, PROFILE.trigger)
      if (!match) {
        setTrigger(null)
        return
      }
      if (match.closed) {
        const exact = findByAlias(loaded, match.query, { caseSensitive: PROFILE.caseSensitiveAliases })
        if (exact) insertAt(input.value, match.start, match.end + 1, exact)
        else setTrigger(null)
        return
      }
      setTrigger((current) =>
        current && current.start === match.start && current.query === match.query
          ? current
          : { start: match.start, end: match.end, query: match.query },
      )
      setHighlight(0)
    },
    [insertAt],
  )

  /**
   * Read the input after an edit. The index is fetched on the first trigger;
   * once it lands the field is read again, so the menu opens or a `:smile:`
   * typed while it loaded commits.
   */
  const evaluate = useCallback(
    (input: HTMLInputElement) => {
      const loaded = indexRef.current
      if (loaded) {
        evaluateWith(input, loaded)
        return
      }
      setTrigger(null)
      const before = textBeforeCaret(input)
      if (before === null || !findTrigger(before, PROFILE.trigger)) return
      void PROFILE.loader.load().then((fresh) => {
        if (!fresh) return
        indexRef.current = fresh
        setIndex(fresh)
        const current = inputRef.current
        if (current && document.activeElement === current) evaluateWith(current, fresh)
      })
    },
    [evaluateWith],
  )

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    setDraft(event.target.value)
    setOverLimit(false)
    if ((event.nativeEvent as InputEvent).isComposing) return
    evaluate(event.target)
  }

  const pick = useCallback(
    (rowIndex: number) => {
      const entry = rows[rowIndex]
      const input = inputRef.current
      if (!entry || !trigger || !input) return
      insertAt(input.value, trigger.start, trigger.end, entry)
    },
    [rows, trigger, insertAt],
  )

  const commit = () => {
    const next = convertWholeShortcode(indexRef.current, draft.trim())
    if (next !== draft) setDraft(next)
    if (next.length > GLYPH_EMOJI_MAX) {
      setOverLimit(true)
      return
    }
    setOverLimit(false)
    if (next !== value) onCommit(next || null)
  }

  /** Stop a key the menu handled from reaching the form or a surrounding dialog. */
  const swallow = (event: KeyboardEvent<HTMLInputElement>) => {
    event.preventDefault()
    event.stopPropagation()
    // A dialog that listens on `document` beside React's own root listener
    // still hears a stopped event; stop it there too.
    event.nativeEvent.stopImmediatePropagation()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (open) {
      switch (event.key) {
        case 'ArrowDown':
          swallow(event)
          if (rows.length > 0) setHighlight((h) => (h + 1) % rows.length)
          return
        case 'ArrowUp':
          swallow(event)
          if (rows.length > 0) setHighlight((h) => (h - 1 + rows.length) % rows.length)
          return
        case 'Enter':
          swallow(event)
          if (rows.length > 0) pick(highlight)
          else setTrigger(null)
          return
        case 'Tab':
          if (rows.length > 0) {
            swallow(event)
            pick(highlight)
          } else {
            setTrigger(null)
          }
          return
        case 'Escape':
          swallow(event)
          setTrigger(null)
          return
        default:
          return
      }
    }
    if (event.key === 'Enter') commit()
  }

  const pickRef = useRef(pick)
  useEffect(() => {
    pickRef.current = pick
  }, [pick])

  // The menu's anchor: a fixed box over the input, on <body> so the menu
  // escapes dialogs and the workspace's stacking contexts.
  useEffect(() => {
    if (!open) return
    const element = document.createElement('div')
    element.className = 'qt-emoji-field-anchor'
    document.body.appendChild(element)
    const place = () => {
      const rect = inputRef.current?.getBoundingClientRect()
      if (!rect) return
      element.style.left = `${rect.left}px`
      element.style.top = `${rect.top}px`
      element.style.width = `${rect.width}px`
      element.style.height = `${rect.height}px`
    }
    place()
    // A pick by pointer is handled here, in the capture phase, so the
    // mousedown neither moves focus off the input nor reaches a dialog's
    // outside-click listener.
    const onPointerDown = (event: MouseEvent) => {
      const option = (event.target as Element | null)?.closest?.('[role="option"]')
      event.preventDefault()
      event.stopPropagation()
      if (!option?.id) return
      const at = Number(option.id.slice(option.id.lastIndexOf('-') + 1))
      if (Number.isInteger(at)) pickRef.current(at)
    }
    element.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    setAnchor(element)
    return () => {
      element.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      element.remove()
      setAnchor(null)
    }
  }, [open])

  const anchorRef = useMemo(() => ({ current: anchor }), [anchor])
  const menuRows = useMemo<TypeaheadRow[]>(
    () =>
      rows.map((entry) => ({
        key: entry.char,
        glyph: entry.char,
        label: entry.name,
        detail: entry.aliases[0] ? PROFILE.ui.formatAlias(entry.aliases[0]) : undefined,
      })),
    [rows],
  )
  const activeId = open && rows[highlight] ? typeaheadOptionId(listboxId, highlight) : undefined
  const describedBy = [ariaDescribedBy, overLimit ? errorId : null].filter(Boolean).join(' ') || undefined

  return (
    <>
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={activeId}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        aria-invalid={overLimit || undefined}
        autoComplete="off"
        spellCheck={false}
        value={draft}
        placeholder={placeholder}
        disabled={disabled}
        className={className}
        onChange={handleChange}
        onCompositionEnd={(event) => evaluate(event.currentTarget)}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          setTrigger(null)
          commit()
        }}
      />
      {overLimit && (
        <p id={errorId} className="qt-text-xs qt-text-destructive mt-1" role="alert">
          An emoji may be at most {GLYPH_EMOJI_MAX} characters.
        </p>
      )}
      {open && anchor && (
        <MenuPortal
          anchorElementRef={anchorRef}
          rows={menuRows}
          selectedIndex={rows.length > 0 ? highlight : null}
          onSelect={pick}
          onHighlight={setHighlight}
          emptyLabel={PROFILE.ui.emptyLabel}
          listboxId={listboxId}
        />
      )}
    </>
  )
}

export default EmojiField
