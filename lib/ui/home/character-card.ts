/**
 * The framework-free half of the home page's portrait card: its limits, what
 * it lists, and where an open card sits. Shared by the React `CharacterCard`
 * (`components/homepage/`) and the Angular one
 * (`web/src/app/surfaces/home/character-card.ts`).
 *
 * @module lib/ui/home/character-card
 */

import { compareTitles } from '@/lib/utils/title-sort'
import { deriveProgression, type DerivedProgression } from '@/lib/progressions/engine'
import type { Progression } from '@/lib/progressions/schema'
import type { HomepageCharacter } from '@/lib/services/home-data.types'

/** How long the pointer rests before the card opens, so a pass across the wall opens nothing. */
export const HOVER_OPEN_DELAY_MS = 180
/** Group badges shown before the rest fold into one "+N" badge. */
export const MAX_GROUP_BADGES = 6
/** Progressions listed before the rest fold into "and N more under way". */
export const MAX_PROGRESSION_ROWS = 3
/** Room, in px, the card keeps from every edge it can be seen within (0.5 rem). */
const VIEWPORT_MARGIN_PX = 8

/** Where this opening of the card sits, after it has measured itself once. */
export interface CardFit {
  /** Horizontal shift in px (positive = right) that brings the card back on screen. */
  nudge: number
  /** Vertical shift in px (positive = down), when neither side of the portrait has room. */
  nudgeY: number
  /** The vertical side, when the wall's choice would cross the visible edge. */
  placement: 'above' | 'below' | null
}

export const NO_FIT: CardFit = { nudge: 0, nudgeY: 0, placement: null }

export interface Bounds {
  top: number
  right: number
  bottom: number
  left: number
}

/**
 * The part of the window `element` can actually be seen in: the viewport,
 * narrowed by every ancestor that clips its overflow (the workspace pane's
 * scroller, a split pane). A card past those edges is cut off as surely as
 * one past the window's.
 */
export function visibleBounds(element: Element): Bounds {
  const bounds: Bounds = { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = window.getComputedStyle(node)
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
    const rect = node.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    bounds.top = Math.max(bounds.top, rect.top)
    bounds.left = Math.max(bounds.left, rect.left)
    bounds.right = Math.min(bounds.right, rect.right)
    bounds.bottom = Math.min(bounds.bottom, rect.bottom)
  }
  return bounds
}

export interface ActiveProgression {
  id: string
  progression: Progression
  derived: DerivedProgression
}

/** The progressions under way at `nowMs`, soonest end first; open-ended ones (endMs Infinity) last, by name. */
export function activeProgressions(progressions: HomepageCharacter['progressions'], nowMs: number): ActiveProgression[] {
  return Object.entries(progressions ?? {})
    .map(([id, progression]) => ({ id, progression, derived: deriveProgression(id, progression, nowMs) }))
    .filter((entry) => entry.derived.state === 'active')
    .sort((a, b) =>
      a.derived.endMs === b.derived.endMs
        ? compareTitles(a.progression.name, b.progression.name)
        : a.derived.endMs < b.derived.endMs
          ? -1
          : 1,
    )
}

/**
 * Where a card that has just opened must move to be seen whole, or null when
 * it is well where it is: shifted back inside what is visible, and flipped to
 * the other side of the portrait when its own side has no room.
 */
export function fitCard(
  card: DOMRect,
  anchor: DOMRect,
  visible: Bounds,
  placement: 'above' | 'below',
): CardFit | null {
  const margin = VIEWPORT_MARGIN_PX

  let nudge = 0
  if (card.right > visible.right - margin) nudge = visible.right - margin - card.right
  if (card.left + nudge < visible.left + margin) nudge = visible.left + margin - card.left

  // Room on each side of the portrait; negative is how far the card would overrun.
  const roomAbove = anchor.top - card.height - (visible.top + margin)
  const roomBelow = visible.bottom - margin - (anchor.bottom + card.height)
  let side: 'above' | 'below' = placement
  if (side === 'above' && roomAbove < 0 && (roomBelow >= 0 || roomBelow > roomAbove)) side = 'below'
  else if (side === 'below' && roomBelow < 0 && (roomAbove >= 0 || roomAbove > roomBelow)) side = 'above'
  // Neither side has room: slide the card over the portrait until its far edge shows.
  let nudgeY = 0
  if (side === 'above' && roomAbove < 0) nudgeY = -roomAbove
  if (side === 'below' && roomBelow < 0) nudgeY = roomBelow

  const flipped = side === placement ? null : side
  if (nudge === 0 && nudgeY === 0 && !flipped) return null
  return { nudge: Math.round(nudge), nudgeY: Math.round(nudgeY), placement: flipped }
}

/** Whether focus arrived by keyboard; engines without `:focus-visible` count every focus. */
export function isKeyboardFocus(element: Element): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return true
  }
}

/** A connection profile's name on the card, without a leading provider prefix (e.g., "GROK/grok-4.20..." → "grok-4.20..."). */
export function profileLabel(profile: { provider: string; modelName: string; name: string }): string {
  const name = profile.name || profile.modelName || ''
  if (!name) return ''
  const provider = profile.provider || ''
  const prefixes = [`${provider}/`, `${provider.toLowerCase()}/`]
  for (const prefix of prefixes) {
    if (name.startsWith(prefix)) return name.slice(prefix.length)
  }
  return name
}
