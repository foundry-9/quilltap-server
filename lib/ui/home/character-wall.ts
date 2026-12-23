/**
 * How the home page's wall of portraits is laid out: how many stand abreast,
 * how many are shown, and which row is the last. Shared by the React
 * `CharactersSection` (`components/homepage/`) and the Angular one
 * (`web/src/app/surfaces/home/characters-section.ts`).
 *
 * @module lib/ui/home/character-wall
 */

/** Narrowest a portrait tile gets, where the grid's own tracks cannot be read. */
const PORTRAIT_MIN_WIDTH = 96
/** Gap between tiles, likewise. */
const PORTRAIT_GAP = 8
/** Rows of portraits shown; a wall three or fewer abreast (a phone) gets a third. */
const PORTRAIT_ROWS = 2
const NARROW_WALL_COLUMNS = 3
const NARROW_WALL_ROWS = 3
/** Columns assumed until the wall has been measured. */
export const DEFAULT_COLUMNS = 6

/**
 * How many tiles sit side by side at this width, or null when the wall is not
 * laid out. The grid's resolved tracks are the truth (an auto-fill grid lists
 * every column, filled or not); the arithmetic stands in where they cannot be
 * read.
 */
export function measureWallColumns(wall: HTMLElement): number | null {
  const grid = wall.querySelector('.qt-characters-grid')
  const tracks = grid
    ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(track => track.endsWith('px')).length
    : 0
  const byWidth = Math.floor((wall.clientWidth + PORTRAIT_GAP) / (PORTRAIT_MIN_WIDTH + PORTRAIT_GAP))
  const next = Math.max(2, tracks || byWidth)
  if (tracks === 0 && wall.clientWidth === 0) return null
  return next
}

/** What the wall shows at a given number of columns. */
export interface WallLayout {
  /** How many of the visible characters are drawn. */
  shownCount: number
  /** Whether the last place is the "everyone" tile. */
  overflowing: boolean
  /** The index of the last row of tiles, the "everyone" tile included. */
  lastRow: number
}

/**
 * Lay out `visible` characters, `columns` abreast; `hiddenFromWall` more exist
 * that were not sent.
 */
export function wallLayout(columns: number, visible: number, hiddenFromWall: number): WallLayout {
  const rows = columns <= NARROW_WALL_COLUMNS ? NARROW_WALL_ROWS : PORTRAIT_ROWS
  const capacity = columns * rows
  const overflowing = visible > capacity || hiddenFromWall > 0
  // The last place is the "everyone" tile when there is anyone left to see.
  const shownCount = overflowing ? Math.min(visible, Math.max(1, capacity - 1)) : visible
  // A card opens away from the wall: below the last row, above the others.
  const lastRow = Math.floor((shownCount + (overflowing ? 1 : 0) - 1) / columns)
  return { shownCount, overflowing, lastRow }
}
