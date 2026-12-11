'use client'

/**
 * The rail as a drawer, on a narrow viewport.
 *
 * Below `NARROW_MAX_WIDTH` the left rail (`aside.qt-left-sidebar`) is
 * off-canvas. The Menu button (`qt-narrow-menu-button`, at the start of the
 * page toolbar's left group, drawn only by CSS at narrow width) opens it; the
 * scrim, Escape, a choice in the rail and a widening window close it. Which of
 * the two it is lives here, so the toolbar's button and the rail read one
 * state. Outside the provider (a test that renders the rail alone) there is no
 * drawer and the rail is the rail.
 *
 * @module components/layout/narrow-drawer
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useNarrowLayout } from '@/hooks/useNarrowLayout'

/** The rail's element id, for the Menu button's `aria-controls`. */
export const NARROW_DRAWER_ID = 'main-navigation-drawer'

interface NarrowDrawerValue {
  /** The drawer is open (meaningful only while narrow). */
  open: boolean
  /** The viewport is narrow, so the rail is a drawer. */
  narrow: boolean
  toggle: () => void
  close: () => void
}

const NarrowDrawerContext = createContext<NarrowDrawerValue | null>(null)

export function NarrowDrawerProvider({ children }: { children: ReactNode }) {
  const narrow = useNarrowLayout()
  const [open, setOpen] = useState(false)

  // Widening the window puts the rail back in place: the drawer closes so a
  // later narrowing starts closed (adjusted while rendering, not in an effect).
  const [wasNarrow, setWasNarrow] = useState(narrow)
  if (wasNarrow !== narrow) {
    setWasNarrow(narrow)
    if (!narrow) setOpen(false)
  }

  const toggle = useCallback(() => setOpen((prev) => !prev), [])
  const close = useCallback(() => setOpen(false), [])

  const value = useMemo<NarrowDrawerValue>(
    () => ({ open: narrow && open, narrow, toggle, close }),
    [narrow, open, toggle, close],
  )
  return <NarrowDrawerContext.Provider value={value}>{children}</NarrowDrawerContext.Provider>
}

/** The drawer's state, or null outside the app shell. */
export function useNarrowDrawerOptional(): NarrowDrawerValue | null {
  return useContext(NarrowDrawerContext)
}

/**
 * The page toolbar's Menu button. Always rendered (so a phone's first paint,
 * before hydration, already has it); `_narrow.css` hides it at wide widths.
 */
export function NarrowMenuButton() {
  const drawer = useNarrowDrawerOptional()
  if (!drawer) return null
  return (
    <button
      type="button"
      className="qt-narrow-menu-button"
      onClick={drawer.toggle}
      aria-expanded={drawer.open}
      aria-controls={NARROW_DRAWER_ID}
    >
      Menu
    </button>
  )
}
