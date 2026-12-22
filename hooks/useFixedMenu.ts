'use client'

/**
 * A ⋮-style menu fixed to the viewport beside its button.
 *
 * A menu positioned `absolute` inside a scrolling list is clipped by that list
 * and painted under whatever sits below it (a dialog footer, the next row).
 * Fixing it to the viewport lets it escape both; it opens upward when the room
 * below is short and the room above is longer. A fixed menu would drift from
 * its button, so any scroll outside the container, or a resize, closes it.
 *
 * An ancestor with a `transform`, `filter`, `backdrop-filter`, `perspective`,
 * paint/layout containment or a matching `will-change` captures
 * `position: fixed`: the menu is then placed against that ancestor's box, not
 * the viewport. `fixedContainingBlock` finds such an ancestor and the
 * placement subtracts its offset, so a menu in the character page's blurred
 * sticky header still lands beside its button. (The `qt-card` rule that lifts
 * a card with an open popup also clears its hover transform, so give the
 * button `aria-haspopup` and `aria-expanded`.)
 *
 * The menu is right-aligned to its button by default (a ⋮ at the end of a
 * row). A button near the LEFT of the page — the character page's avatar —
 * asks for `align: 'start'` instead, so the menu runs rightward from the
 * button's left edge rather than under the navigation rail (#464).
 *
 * @module hooks/useFixedMenu
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'

import { fixedMenuPlacement, type FixedMenuAlign } from '@/lib/ui/fixed-menu'

// The placement arithmetic lives in `lib/ui/fixed-menu.ts`, shared with the
// Angular app (5.0 port, phase A4).
export { fixedMenuPlacement, type FixedMenuAlign }

const DEFAULT_ROOM = 340

export interface FixedMenu {
  /** Attach to the button the menu opens from. */
  anchorRef: RefObject<HTMLButtonElement | null>
  /** The menu's inline style; null while closed. */
  menuStyle: CSSProperties | null
  open: boolean
  setOpen: (open: boolean) => void
  close: () => void
}

/**
 * @param containerRef - Wraps the button and the menu; scrolling inside it
 *   (the menu's own overflow) does not close the menu.
 * @param align - `'end'` (default) right-aligns the menu to its button;
 *   `'start'` left-aligns it, for a button near the left of the page.
 */
export function useFixedMenu(
  containerRef: RefObject<HTMLElement | null>,
  room: number = DEFAULT_ROOM,
  align: FixedMenuAlign = 'end',
): FixedMenu {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null)
  const open = menuStyle !== null
  const setOpen = useCallback(
    (next: boolean) => setMenuStyle(next && anchorRef.current ? fixedMenuPlacement(anchorRef.current, room, align) : null),
    [room, align],
  )
  const close = useCallback(() => setMenuStyle(null), [])

  useEffect(() => {
    if (!open) return
    const onScroll = (event: Event) => {
      if (containerRef.current && event.target instanceof Node && containerRef.current.contains(event.target)) return
      close()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [open, close, containerRef])

  return { anchorRef, menuStyle, open, setOpen, close }
}
