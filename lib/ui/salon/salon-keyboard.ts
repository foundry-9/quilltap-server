/**
 * Who answers the Salon's document-level keyboard shortcuts.
 *
 * The workspace keeps hidden Salon tabs mounted, and each mounted Salon
 * registers its own shortcuts, so without a gate one Terminal Mode chord
 * opened a terminal in every open chat (#263). A Salon answers a shortcut only
 * while the focused pane is showing it, or one of its own child tabs (its
 * terminal or a document it opened). Outside the workspace (the
 * single-chat route) there is only one Salon, and it always answers.
 *
 * The Salon passes this as the shortcut's `enabled`; the listener itself skips a
 * key pressed inside a dialog (`isFromDialog`, `lib/keyboard/targets.ts`, #304).
 *
 * @module lib/ui/salon/salon-keyboard
 */

import type { WorkspaceState } from '@/lib/workspace/types'
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer'

export function salonOwnsKeyboard(
  state: WorkspaceState | null | undefined,
  salonTabId: string | null,
): boolean {
  if (!state || !salonTabId) return true
  const active = focusedActiveTab(state)
  if (!active) return false
  return active.id === salonTabId || active.parentTabId === salonTabId
}
