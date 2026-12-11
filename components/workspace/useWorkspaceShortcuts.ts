'use client'

/**
 * useWorkspaceShortcuts — keyboard shortcuts for the tabbed workspace.
 *
 * The chords live in the registry (`lib/keyboard/shortcuts.ts`) and are
 * answered through `useShortcut`, which matches `KeyboardEvent.code` (a Mac's
 * Option layer changes `key`, #519), skips text fields and dialogs, and calls
 * `preventDefault` when a handler acts. All of them sit under Primary+Alt
 * (Cmd+Option on a Mac, Ctrl+Alt elsewhere):
 *
 *  - `workspace.next-tab` / `prev-tab` — step through the focused pane's tabs
 *    (wraps). Brackets, since a browser keeps Cmd+Option+arrows and a Linux
 *    desktop Ctrl+Alt+arrows (#518); the arrows stay bound for the desktop app.
 *  - `workspace.go-to-tab` — 1 … 9, the nth tab in the focused pane
 *  - `workspace.close-tab` — close the focused pane's active tab (guarded)
 *  - `workspace.toggle-split` — split off the active tab, or rejoin
 *
 * The handlers read the latest workspace through a ref.
 *
 * @module components/workspace/useWorkspaceShortcuts
 */

import { useEffect, useRef } from 'react'
import { useWorkspace } from '@/components/providers/workspace-provider'
import { getPaneState, isSplit } from '@/lib/workspace/workspace-reducer'
import { useShortcut } from '@/lib/keyboard/use-shortcut'

export function useWorkspaceShortcuts(): void {
  const ws = useWorkspace()
  const wsRef = useRef(ws)
  useEffect(() => {
    wsRef.current = ws
  }, [ws])

  /** The focused pane, its tab order and the index of its active tab. */
  const focused = () => {
    const { state } = wsRef.current
    const pane = state.focusedPane
    const ps = getPaneState(state, pane)
    if (!ps) return null
    const { order, activeTabId } = ps
    return { pane, order, activeTabId, activeIndex: activeTabId ? order.indexOf(activeTabId) : -1 }
  }

  const step = (dir: 1 | -1) => {
    const f = focused()
    if (!f || f.order.length < 2) return false
    const base = f.activeIndex < 0 ? 0 : f.activeIndex
    wsRef.current.setActive(f.pane, f.order[(base + dir + f.order.length) % f.order.length])
  }

  useShortcut('workspace.next-tab', () => step(1))
  useShortcut('workspace.prev-tab', () => step(-1))

  useShortcut('workspace.go-to-tab', (_e, match) => {
    const f = focused()
    const n = typeof match === 'object' ? match.digit - 1 : -1
    if (!f || n < 0 || n >= f.order.length) return false
    wsRef.current.setActive(f.pane, f.order[n])
  })

  useShortcut('workspace.close-tab', () => {
    const f = focused()
    if (!f?.activeTabId) return false
    // A user close: the tab's close guard may save first or refuse (#222).
    void wsRef.current.requestCloseTab(f.activeTabId)
  })

  useShortcut('workspace.toggle-split', () => {
    const f = focused()
    if (!f) return false
    const { state, unsplit, splitTo } = wsRef.current
    if (isSplit(state)) {
      unsplit()
    } else if (f.activeTabId && f.order.length >= 2) {
      // Only split off a tab when one would remain behind in this pane.
      splitTo(f.activeTabId, 'right')
    }
  })
}
