/**
 * `segmentedButtonClass` (`lib/ui/segmented`).
 */

import { segmentedButtonClass } from '@/lib/ui/segmented'

describe('SegmentedRadioGroup', () => {

  it('draws the extra-small size', () => {
    expect(segmentedButtonClass('xs')('a', false)).toBe('px-2 py-1 text-xs qt-button qt-button-ghost')
    expect(segmentedButtonClass('xs')('a', true)).toBe('px-2 py-1 text-xs qt-button qt-button-primary')
  })
})
