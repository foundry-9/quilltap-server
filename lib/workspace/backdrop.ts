/**
 * Which background the workspace paints: the rule of `WorkspaceBackdrop`
 * (React, `components/workspace/workspace-backdrop.tsx`; Angular,
 * `web/src/app/workspace/workspace-backdrop.ts`), shared by both.
 *
 *  - A **conversation with a background image wins** → it fills the screen.
 *  - Otherwise, **no split** → the single active tab's background fills the screen.
 *  - Otherwise (**split**) → each pane's active-tab background dominates its own
 *    side and softly crossfades across the divider.
 *
 * @module lib/workspace/backdrop
 */

import type { WorkspaceState } from './types'

export interface BackdropEntry {
  url: string
  isSalon: boolean
}

export interface BackdropChoice {
  /** Unmasked, fills the screen. */
  fullUrl: string | null
  /** Split: dominates the left, fades at the divider. */
  leftUrl: string | null
  /** Split: dominates the right, fades at the divider. */
  rightUrl: string | null
}

export function arbitrateBackdrop(
  state: WorkspaceState,
  entries: Record<string, BackdropEntry>,
  narrow: boolean,
): BackdropChoice {
  // Narrow, a split shows one pane at a time, so the backdrop is unsplit.
  const split = state.panes.right != null && !narrow
  const leftActive = state.panes.left.activeTabId
  const rightActive = state.panes.right?.activeTabId ?? null
  const leftBg = leftActive ? entries[leftActive] : undefined
  const rightBg = rightActive ? entries[rightActive] : undefined

  // A conversation (Salon) with a background always wins, full-screen; prefer
  // the focused pane when both panes are Salons-with-backgrounds.
  const order = state.focusedPane === 'right' ? [rightBg, leftBg] : [leftBg, rightBg]
  const salonWin = order.find((b) => b?.isSalon && b.url)

  let fullUrl: string | null = null // unmasked, fills the screen
  let leftUrl: string | null = null // split: dominates the left, fades at the divider
  let rightUrl: string | null = null // split: dominates the right, fades at the divider

  if (salonWin) {
    fullUrl = salonWin.url
  } else if (!split) {
    fullUrl = (state.panes.right && state.focusedPane === 'right' ? rightBg : leftBg)?.url ?? null
  } else {
    leftUrl = leftBg?.url ?? null
    rightUrl = rightBg?.url ?? null
  }

  return { fullUrl, leftUrl, rightUrl }
}
