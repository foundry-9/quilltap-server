'use client'

/**
 * The user's list-or-tiles choice for a Library view, kept in `localStorage`
 * under the view's `layoutKey` and read through `useSyncExternalStore`, so a
 * server render (always the view's default) hydrates cleanly and every open
 * browser on the same key follows a change made in any of them.
 *
 * @module components/library/layout-memory
 */

import { useCallback, useSyncExternalStore } from 'react'
import type { LibraryLayout } from '@/lib/library/views'

// What was chosen this visit, by key: a private window or blocked storage
// still keeps the choice until the page goes.
const sessionLayouts = new Map<string, LibraryLayout>()
const listeners = new Map<string, Set<() => void>>()

function isLayout(value: unknown): value is LibraryLayout {
  return value === 'list' || value === 'grid'
}

function readStoredLayout(key: string, fallback: LibraryLayout): LibraryLayout {
  const session = sessionLayouts.get(key)
  if (session) return session
  try {
    const stored = window.localStorage.getItem(key)
    return isLayout(stored) ? stored : fallback
  } catch {
    return fallback
  }
}

function subscribe(key: string, listener: () => void): () => void {
  const set = listeners.get(key) ?? new Set<() => void>()
  listeners.set(key, set)
  set.add(listener)
  return () => {
    set.delete(listener)
  }
}

function storeLayout(key: string, layout: LibraryLayout): void {
  sessionLayouts.set(key, layout)
  try {
    window.localStorage.setItem(key, layout)
  } catch {
    // A private window or blocked storage: the choice lasts this visit only.
  }
  listeners.get(key)?.forEach((listener) => listener())
}

/** The layout remembered under `key` (else `fallback`), and the setter that remembers a new one. */
export function useRememberedLayout(key: string, fallback: LibraryLayout): [LibraryLayout, (layout: LibraryLayout) => void] {
  const layout = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(key, listener), [key]),
    () => readStoredLayout(key, fallback),
    () => fallback,
  )
  const setLayout = useCallback((next: LibraryLayout) => storeLayout(key, next), [key])
  return [layout, setLayout]
}
