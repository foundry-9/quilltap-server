/**
 * The usual look of a segmented radio group's options: joined buttons, the
 * chosen one primary. Used by the `qt-segmented-radio-group`.
 *
 * @module lib/ui/segmented
 */

/** The usual look: joined buttons, the chosen one primary. */
export function segmentedButtonClass(size: 'xs' | 'sm'): (value: string, selected: boolean) => string {
  const spacing = size === 'xs' ? 'px-2 py-1 text-xs' : 'px-3 py-1 text-sm'
  return (_value, selected) => `${spacing} ${selected ? 'qt-button qt-button-primary' : 'qt-button qt-button-ghost'}`
}
