'use client'

/**
 * The narrow layout, asked from code.
 *
 * `useNarrowLayout()` answers whether the viewport is at or below
 * `NARROW_MAX_WIDTH` (`lib/layout/breakpoints.ts`), and follows it as the
 * window narrows and widens. It reads `matchMedia` through
 * `useSyncExternalStore` with a server snapshot of `false`: the server cannot
 * know the width, so the server render and the hydrating render both draw the
 * wide layout and React re-renders with the real answer straight after, with
 * no hydration mismatch. What a phone shows before that re-render is decided by
 * CSS alone (`_narrow.css` hides the rail and shows the Menu button on the same
 * media query), so the first paint is already the narrow shell; only the
 * one-pane choice for a split workspace waits for the hook.
 *
 * `NarrowLayoutProvider` (mounted once by the app shell) keeps
 * `--qt-app-height` on `<html>` equal to `visualViewport.height` while the
 * viewport is narrow, for browsers that ignore the viewport's
 * `interactive-widget=resizes-content` and leave an on-screen keyboard over
 * the page; it removes the property when the viewport is wide.
 *
 * @module hooks/useNarrowLayout
 */

import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints'

/** The `<html>` custom property the narrow `.qt-app-layout` takes its height from. */
export const APP_HEIGHT_PROPERTY = '--qt-app-height'

function narrowQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(NARROW_MEDIA_QUERY)
}

function subscribe(onChange: () => void): () => void {
  const mql = narrowQuery()
  if (!mql) return () => {}
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

function getSnapshot(): boolean {
  return narrowQuery()?.matches === true
}

function getServerSnapshot(): boolean {
  return false
}

/** Whether the viewport is narrow (at or below `NARROW_MAX_WIDTH`). False on the server and while hydrating. */
export function useNarrowLayout(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/**
 * Keeps `--qt-app-height` on `<html>` while the viewport is narrow. Renders
 * its children unchanged.
 */
export function NarrowLayoutProvider({ children }: { children?: ReactNode }) {
  const narrow = useNarrowLayout()

  useEffect(() => {
    const root = document.documentElement
    const viewport = window.visualViewport
    if (!narrow || !viewport) {
      root.style.removeProperty(APP_HEIGHT_PROPERTY)
      return
    }
    const apply = () => root.style.setProperty(APP_HEIGHT_PROPERTY, `${Math.round(viewport.height)}px`)
    apply()
    viewport.addEventListener('resize', apply)
    return () => {
      viewport.removeEventListener('resize', apply)
      root.style.removeProperty(APP_HEIGHT_PROPERTY)
    }
  }, [narrow])

  return children ?? null
}
