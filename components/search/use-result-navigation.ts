'use client'

/**
 * Keyboard use of a search box's results: the one hook behind the search
 * bar's input and the search dialog's input (#517).
 *
 * The input is a combobox over a listbox. Every row a person could pick is a
 * `role="option"` element with a stable id, inside the element `listRef`
 * points at — the results, each group's "Show all" row, and the open chat's
 * matches. The hook reads them from the DOM in display order when a key is
 * pressed, so it never has to know what kinds of row there are.
 *
 * - Down and Up move the active row, wrapping at either end; with the list
 *   closed they open it.
 * - Home and End jump to the first and last row while the list is open.
 * - Enter opens the active row. With no active row it opens the first row
 *   when results for the term in the box are shown, and otherwise searches.
 * - Escape is the caller's.
 *
 * Opening a row is a real click on it, so a key does exactly what a pointer
 * does: a result's link, a document's open-in-chat upgrade, a "Show all" row.
 *
 * @module components/search/use-result-navigation
 */

import { useCallback, useState, type KeyboardEvent, type RefObject } from 'react'

export interface ResultNavigationOptions {
  /** The element holding every option (the listbox). */
  listRef: RefObject<HTMLElement | null>
  /** The listbox's id, for `aria-controls`. */
  listboxId: string
  /** Whether the results are on screen. */
  isOpen: boolean
  /**
   * The active row is forgotten when this changes: a new term in the box, a
   * new search or a new filter.
   */
  resetKey: string
  /** True when the rows on screen are the results for the term in the box. */
  resultsCurrent: boolean
  /** Search for the term in the box now. */
  searchNow: () => void
  /** Show the results, when an arrow key is pressed while they are hidden. */
  onOpen?: () => void
}

export interface ResultNavigation {
  /** The id of the active option, or null. */
  activeId: string | null
  /** Spread onto the input. */
  comboboxProps: {
    role: 'combobox'
    'aria-expanded': boolean
    'aria-controls': string
    'aria-autocomplete': 'list'
    'aria-activedescendant': string | undefined
  }
  /** Call from the input's key handler; true when the key was handled. */
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => boolean
}

/**
 * A stable DOM id for an option: the listbox's id plus the parts that name
 * the row, with anything an id should not hold replaced.
 */
export function searchOptionId(listboxId: string, ...parts: string[]): string {
  return [listboxId, ...parts].join('-').replace(/[^A-Za-z0-9_:-]/g, '_')
}

export function useResultNavigation({
  listRef,
  listboxId,
  isOpen,
  resetKey,
  resultsCurrent,
  searchNow,
  onOpen,
}: ResultNavigationOptions): ResultNavigation {
  // The active row belongs to the key it was chosen under; a new key reads as
  // "no active row" without an effect to clear it.
  const [active, setActive] = useState<{ key: string; id: string } | null>(null)
  const activeId = active && active.key === resetKey ? active.id : null

  const options = useCallback((): HTMLElement[] => {
    const list = listRef.current
    return list ? Array.from(list.querySelectorAll<HTMLElement>('[role="option"]')) : []
  }, [listRef])

  const activate = useCallback((option: HTMLElement) => {
    setActive({ key: resetKey, id: option.id })
    // jsdom has no scrollIntoView.
    option.scrollIntoView?.({ block: 'nearest' })
  }, [resetKey])

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>): boolean => {
    if (e.nativeEvent.isComposing) return false

    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault()
        if (!isOpen) {
          onOpen?.()
          return true
        }
        const rows = options()
        if (rows.length === 0) return true
        const at = activeId ? rows.findIndex((row) => row.id === activeId) : -1
        const next = e.key === 'ArrowDown'
          ? (at + 1) % rows.length
          : (at <= 0 ? rows.length - 1 : at - 1)
        activate(rows[next])
        return true
      }
      case 'Home':
      case 'End': {
        if (!isOpen) return false
        const rows = options()
        if (rows.length === 0) return false
        e.preventDefault()
        activate(e.key === 'Home' ? rows[0] : rows[rows.length - 1])
        return true
      }
      case 'Enter': {
        e.preventDefault()
        const rows = isOpen ? options() : []
        const chosen = activeId ? rows.find((row) => row.id === activeId) : undefined
        if (chosen) {
          chosen.click()
          return true
        }
        if (resultsCurrent && rows.length > 0) {
          rows[0].click()
          return true
        }
        searchNow()
        return true
      }
      default:
        return false
    }
  }, [isOpen, onOpen, options, activeId, activate, resultsCurrent, searchNow])

  return {
    activeId,
    comboboxProps: {
      role: 'combobox',
      'aria-expanded': isOpen,
      'aria-controls': listboxId,
      'aria-autocomplete': 'list',
      'aria-activedescendant': isOpen && activeId ? activeId : undefined,
    },
    onKeyDown,
  }
}
