/**
 * The typeahead menu's framework-free parts: the shape of a row and the id of
 * an option. Shared by the React menu (`components/chat/lexical/typeahead/`)
 * and its Angular port (`web/src/app/ui/typeahead-menu.ts`).
 *
 * @module lib/ui/typeahead
 */

/**
 * One rendered row in a typeahead menu. `Glyph` is what the surface can draw
 * as the leading glyph: a string in the Angular menu, any node in React's.
 */
export interface TypeaheadRow<Glyph = string> {
  /** Stable identity — also the underlying Lexical `MenuOption` key. */
  key: string
  /** Leading glyph: an emoji character, or an icon element. */
  glyph?: Glyph
  /** Primary label. With the detail, it is the row's accessible name: an option is named by the text it shows (WCAG 2.5.3). */
  label: string
  /** Muted trailing detail, e.g. `:shortcode:`. */
  detail?: string
}

/** Row `id`s are derived, not stored, so the plugin can point at one by index. */
export function typeaheadOptionId(listboxId: string, index: number): string {
  return `${listboxId}-option-${index}`
}
