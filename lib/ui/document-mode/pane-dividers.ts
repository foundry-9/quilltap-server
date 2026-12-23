/**
 * How far the Salon's two pane dividers may travel: the one between the chat
 * and its right pane, and the one between a document and a terminal stacked in
 * that pane. Positions are percentages of the container. No framework.
 *
 * @module lib/ui/document-mode/pane-dividers
 */

const MIN_PANE_PX = 200
const ABSOLUTE_MIN_PCT = 20
const ABSOLUTE_MAX_PCT = 80
/** The document / terminal divider's furthest positions. */
export const ROW_DIVIDER_BOUNDS = { min: ABSOLUTE_MIN_PCT, max: ABSOLUTE_MAX_PCT }

/** Holds the document / terminal divider so each pane keeps its least height. */
export function clampRowDivider(rawPercentage: number, containerHeight: number): number {
  if (containerHeight <= 0) {
    return Math.max(ABSOLUTE_MIN_PCT, Math.min(ABSOLUTE_MAX_PCT, Math.round(rawPercentage)))
  }
  const minTopPct = (MIN_PANE_PX / containerHeight) * 100
  const maxTopPct = 100 - (MIN_PANE_PX / containerHeight) * 100
  const lower = Math.max(ABSOLUTE_MIN_PCT, minTopPct)
  const upper = Math.min(ABSOLUTE_MAX_PCT, maxTopPct)
  const clamped = Math.max(lower, Math.min(upper, rawPercentage))
  return Math.round(clamped)
}

/** The chat / right-pane divider's furthest positions. */
export const COLUMN_DIVIDER_BOUNDS = { min: 20, max: 80 }

/** Holds the chat / right-pane divider so each side keeps its least width. */
export function clampColumnDivider(rawPercentage: number, containerWidth: number): number {
  if (containerWidth <= 0) {
    return Math.max(20, Math.min(80, Math.round(rawPercentage)))
  }

  const minChatPercent = (320 / containerWidth) * 100
  const maxChatPercent = 100 - (360 / containerWidth) * 100
  const clamped = Math.max(minChatPercent, Math.min(maxChatPercent, rawPercentage))

  return Math.max(20, Math.min(80, Math.round(clamped)))
}
