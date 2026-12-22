/**
 * Asking a collapsed section to open: a window event carrying the section's
 * anchor. `revealAnchor` asks; a section listens for {@link REVEAL_EVENT} and
 * opens when the detail is its own anchor. One copy for both UIs (5.0 port,
 * phase A4).
 *
 * @module lib/ui/anchor-reveal
 */

export const REVEAL_EVENT = 'qt:reveal-anchor'

export function revealAnchor(anchor: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<string>(REVEAL_EVENT, { detail: anchor }))
}
