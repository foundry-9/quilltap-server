/**
 * The usual look of a segmented radio group's options: joined buttons, the
 * chosen one primary. One copy for the React `SegmentedRadioGroup` and the
 * Angular `qt-segmented-radio-group` (5.0 port, phase A4).
 *
 * @module lib/ui/segmented
 */

/** The usual look: joined buttons, the chosen one primary. */
export function segmentedButtonClass(size: 'xs' | 'sm'): (value: string, selected: boolean) => string {
  const spacing = size === 'xs' ? 'px-2 py-1 text-xs' : 'px-3 py-1 text-sm'
  return (_value, selected) => `${spacing} ${selected ? 'qt-button qt-button-primary' : 'qt-button qt-button-ghost'}`
}
