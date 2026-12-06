'use client'

/**
 * The ⋮ menu every folder-of-items browser row carries (the wardrobe's, the
 * Inventory's, the Scriptorium's — items and folders alike), stated once.
 *
 * A row declares its actions as `MenuEntry` values; entries that are `false`,
 * `null` or `undefined` are dropped, so a row can write
 * `manageable && { … }` inline. The menu is fixed to the viewport beside its
 * button (`useFixedMenu`, so a scrolling list cannot clip it), and behaves as
 * a WAI-ARIA menu button:
 *
 *   - opening it focuses the first enabled entry;
 *   - ↓ / ↑ move between enabled entries (wrapping), Home / End jump to the
 *     ends;
 *   - Escape closes it and returns focus to the ⋮ button — swallowed in the
 *     capture phase, so an enclosing dialog stays open;
 *   - Tab, an outside click, a scroll outside the menu or a resize close it.
 *
 * Choosing an entry closes the menu, puts focus back on the button (a dialog
 * the action opens restores focus there when it closes), then runs it.
 *
 * An entry with `children` is a submenu, drilled into in place rather than
 * flown out beside the menu (which a narrow dialog would clip): choosing it —
 * or → on it — swaps the list for a *Back* entry and the children; ← or
 * *Back* returns, with focus on the entry that opened it. Closing the menu
 * forgets the level.
 *
 * An entry with `checked` set is a toggle: a `menuitemcheckbox` carrying
 * `aria-checked`, with a tick in a fixed-width leading column so a group's
 * labels line up ticked or not. Choosing it closes the menu like any other.
 *
 * The button is a ⋮ by default; a `trigger` gives it visible content instead
 * (the Outfit Builder's "Reset…", a garment row's `+` slot picker), keeping
 * every menu behaviour above.
 *
 * @module components/item-browser/ItemActionMenu
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useFixedMenu, type FixedMenuAlign } from '@/hooks/useFixedMenu'
import { useClickOutside } from '@/hooks/useClickOutside'

export interface MenuEntry {
  /** Stable key; also the entry's `data-action`. */
  key: string
  label: ReactNode
  /** Runs when the entry is chosen. Not called for an entry with `children`. */
  onSelect?: () => void
  disabled?: boolean
  /** Rendered in the destructive colour (Delete). */
  destructive?: boolean
  /** A submenu: choosing the entry shows these in its place. */
  children?: readonly MenuEntryLike[]
  /** A toggle: rendered as a `menuitemcheckbox` with a tick when true. Omit for an ordinary entry. */
  checked?: boolean
}

export type MenuEntryLike = MenuEntry | false | null | undefined

/** A visible menu button in place of the ⋮ glyph. */
export interface MenuTrigger {
  /** What the button shows. */
  content: ReactNode
  /** The button's tooltip; defaults to the menu's `label`. */
  title?: string
  /** The button's class; defaults to the ghost small button. */
  className?: string
  /**
   * The button's accessible name when `content` does not say it (an icon);
   * omitted, the visible content names the button.
   */
  ariaLabel?: string
}

export interface ItemActionMenuProps {
  entries: readonly MenuEntryLike[]
  /** The menu's accessible name (and the ⋮ button's). */
  label?: string
  /** Show this instead of the ⋮ glyph. */
  trigger?: MenuTrigger
  /** Disable the ⋮ button (a browser's select mode). */
  disabled?: boolean
  /** Room the menu wants below its button before it opens upward. */
  room?: number
  /**
   * Which edge of the button the menu lines up with: `'end'` (default, a ⋮ at
   * a row's end) or `'start'` (a button near the left of the page).
   */
  align?: FixedMenuAlign
  /** Tailwind min-width of the menu. */
  minWidthClass?: string
  /** Extra classes for the wrapper around the button (e.g. `h-full` for a trigger that fills its row). */
  containerClassName?: string
}

const ENTRY_CLASS = 'block w-full text-left px-3 py-2 text-sm hover:qt-bg-muted disabled:opacity-50'

/** The entries a row declared, with the falsy ones dropped. */
export function presentEntries(entries: readonly MenuEntryLike[]): MenuEntry[] {
  return entries.filter((e): e is MenuEntry => Boolean(e))
}

function enabledMenuItems(list: HTMLUListElement | null): HTMLButtonElement[] {
  return Array.from(list?.querySelectorAll<HTMLButtonElement>('button:is([role="menuitem"], [role="menuitemcheckbox"]):not(:disabled)') ?? [])
}

export function ItemActionMenu({
  entries,
  label = 'More actions',
  disabled = false,
  room,
  align,
  minWidthClass = 'min-w-[14rem]',
  trigger,
  containerClassName,
}: ItemActionMenuProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const { anchorRef, menuStyle, open, setOpen, close } = useFixedMenu(containerRef, room, align)
  const topItems = presentEntries(entries)
  // The submenu being shown, by its parent's key; only meaningful while open.
  const [submenuKey, setSubmenuKey] = useState<string | null>(null)
  const parent = open && submenuKey ? topItems.find((e) => e.key === submenuKey && e.children) ?? null : null
  const items = parent ? presentEntries(parent.children ?? []) : topItems
  // Where focus lands when the list changes: an entry's key, or the first enabled one.
  const focusKeyRef = useRef<string | null>(null)

  const closeAndRefocus = useCallback(() => {
    close()
    anchorRef.current?.focus()
  }, [close, anchorRef])

  useClickOutside(containerRef, close, { enabled: open, onEscape: closeAndRefocus, escapeCapture: true })

  const openSubmenu = (key: string): void => {
    focusKeyRef.current = null
    setSubmenuKey(key)
  }
  const leaveSubmenu = (): void => {
    focusKeyRef.current = submenuKey
    setSubmenuKey(null)
  }

  // Opening the menu (or changing its level) puts focus on its first enabled
  // entry, or back on the entry a submenu was opened from — without
  // scrolling: the menu is fixed to the viewport, and a scroll the focus
  // provoked in an enclosing pane (a workspace tab) would close it again.
  const level = parent?.key ?? null
  useEffect(() => {
    if (!open) return
    const buttons = enabledMenuItems(listRef.current)
    const wanted = focusKeyRef.current
    focusKeyRef.current = null
    const target = (wanted && buttons.find((b) => b.dataset.action === wanted)) || buttons[0]
    target?.focus({ preventScroll: true })
  }, [open, level])

  const onMenuKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    const buttons = enabledMenuItems(listRef.current)
    if (buttons.length === 0) return
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    let next: number | null = null
    if (event.key === 'ArrowDown') next = at < 0 ? 0 : (at + 1) % buttons.length
    else if (event.key === 'ArrowUp') next = at < 0 ? buttons.length - 1 : (at - 1 + buttons.length) % buttons.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = buttons.length - 1
    else if (event.key === 'ArrowRight') {
      const key = (document.activeElement as HTMLElement | null)?.dataset.action
      if (!parent && key && topItems.some((e) => e.key === key && e.children && !e.disabled)) {
        event.preventDefault()
        openSubmenu(key)
      }
      return
    } else if (event.key === 'ArrowLeft') {
      if (parent) {
        event.preventDefault()
        leaveSubmenu()
      }
      return
    } else if (event.key === 'Tab') {
      close()
      return
    }
    if (next === null) return
    event.preventDefault()
    buttons[next].focus({ preventScroll: true })
  }

  if (topItems.length === 0) return null

  return (
    <div className={containerClassName ? `relative ${containerClassName}` : 'relative'} ref={containerRef}>
      <button
        ref={anchorRef}
        type="button"
        className={trigger?.className ?? 'qt-button-ghost qt-button-sm'}
        aria-label={trigger ? trigger.ariaLabel : label}
        title={trigger?.title ?? label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setSubmenuKey(null)
          setOpen(!open)
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            setSubmenuKey(null)
            setOpen(true)
          }
        }}
      >
        {trigger ? trigger.content : '⋮'}
      </button>
      {open && (
        <div
          role="presentation"
          style={menuStyle ?? undefined}
          className={`z-30 ${minWidthClass} rounded border qt-border-default qt-bg-popover shadow-md`}
        >
          <ul
            ref={listRef}
            role="menu"
            aria-label={parent && typeof parent.label === 'string' ? parent.label : label}
            className="divide-y qt-border-default"
            onKeyDown={onMenuKeyDown}
          >
            {parent && (
              <li role="none">
                <button
                  type="button"
                  role="menuitem"
                  data-action="menu-back"
                  tabIndex={-1}
                  className={`${ENTRY_CLASS} qt-text-secondary`}
                  onClick={leaveSubmenu}
                >
                  <span aria-hidden="true">‹ </span>Back
                </button>
              </li>
            )}
            {items.map((entry) => {
              const hasSubmenu = !parent && presentEntries(entry.children ?? []).length > 0
              const isToggle = !hasSubmenu && entry.checked !== undefined
              return (
                <li key={entry.key} role="none">
                  <button
                    type="button"
                    role={isToggle ? 'menuitemcheckbox' : 'menuitem'}
                    aria-checked={isToggle ? entry.checked : undefined}
                    data-action={entry.key}
                    tabIndex={-1}
                    disabled={entry.disabled}
                    aria-haspopup={hasSubmenu ? 'menu' : undefined}
                    className={`${ENTRY_CLASS}${entry.destructive ? ' qt-text-destructive' : ''}${hasSubmenu ? ' flex items-center justify-between gap-2' : ''}${isToggle ? ' flex items-center gap-2' : ''}`}
                    onClick={() => {
                      if (hasSubmenu) {
                        openSubmenu(entry.key)
                        return
                      }
                      closeAndRefocus()
                      entry.onSelect?.()
                    }}
                  >
                    {hasSubmenu ? (
                      <>
                        <span>{entry.label}</span>
                        <span aria-hidden="true">›</span>
                      </>
                    ) : isToggle ? (
                      <>
                        <span aria-hidden="true" className="inline-block w-4 flex-shrink-0 text-center" data-menu-tick>
                          {entry.checked ? '✓' : ''}
                        </span>
                        <span>{entry.label}</span>
                      </>
                    ) : (
                      entry.label
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
