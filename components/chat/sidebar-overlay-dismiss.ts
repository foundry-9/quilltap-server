/**
 * Narrow-pane sidebar overlay: which pointer-downs dismiss it.
 *
 * The overlay collapses on a click outside its panel. Dialogs opened from inside
 * the sidebar (the Scenario Builder, Save as scenario…) are `BaseModal`s, which
 * portal to `<body>`, so the DOM `contains` check alone calls every click in them
 * "outside" — collapsing the sidebar unmounts the dialog's owner and aborts any
 * run in flight (bug 169). A click inside a `.qt-dialog-overlay` belongs to that
 * dialog, not to the page behind the sidebar.
 */

/** `BaseModal`'s outermost element — covers the dialog and its backdrop. */
export const DIALOG_OVERLAY_SELECTOR = '.qt-dialog-overlay'

/**
 * The attribute on a button that opens and closes the overlay from outside it
 * (the Salon's Participants button on a narrow screen). A press on it is left
 * to its own click, which toggles: dismissing on the pointer-down first would
 * let that click open the overlay again.
 */
export const OVERLAY_TOGGLE_ATTRIBUTE = 'data-sidebar-overlay-toggle'

export function shouldDismissSidebarOverlay(panel: Node | null, target: EventTarget | null): boolean {
  if (!panel || !(target instanceof Node)) return false
  if (panel.contains(target)) return false
  const element = target instanceof Element ? target : target.parentElement
  if (element?.closest(`[${OVERLAY_TOGGLE_ATTRIBUTE}]`)) return false
  return !element?.closest(DIALOG_OVERLAY_SELECTOR)
}
