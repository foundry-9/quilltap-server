/**
 * Calliope's inspector — what its panel works out before it draws: which side
 * of the window to stand on, and where a token's value comes from in words.
 * Shared by the React and the Angular app.
 *
 * @module lib/ui/theme-inspect/panel
 */

import type { TokenTrace } from './model'

/** The side of the window the panel stands on. */
export type Side = 'left' | 'right'

/** The side away from the editor's panel where one is in view, so "Row" lands where it can be seen; null when none is. */
export function sideAwayFromEditor(): Side | null {
  if (typeof document === 'undefined') return null
  for (const editor of Array.from(document.querySelectorAll('[data-inspect-editor]'))) {
    const box = editor.getBoundingClientRect()
    if (box.width === 0 || box.height === 0) continue
    return box.left + box.width / 2 > window.innerWidth / 2 ? 'left' : 'right'
  }
  return null
}

/** Where a traced value comes from, in words. */
export function sourceText(trace: TokenTrace): string {
  if (trace.setByTheme) return 'Set by this theme'
  if (trace.source?.kind === 'choice') return `Set by the ${trace.source.choiceLabel.toLowerCase()} choice`
  if (trace.source?.kind === 'unset') return 'Left unset'
  return 'The house default'
}
