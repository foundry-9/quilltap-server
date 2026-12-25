/**
 * The choices offered for an outfit's components on a move or a copy.
 */

import { componentModeOptions, defaultComponentMode } from '@/lib/ui/wardrobe/component-mode'

describe('component choices', () => {
  it('starts by doing to the components what is done to the outfit', () => {
    expect(defaultComponentMode('move')).toBe('move')
    expect(defaultComponentMode('copy')).toBe('copy')
  })

  it('offers move, copy or leave for a move', () => {
    expect(componentModeOptions('move')).toEqual([
      { value: 'move', label: 'Move the components along with it' },
      { value: 'copy', label: 'Copy the components (originals stay behind)' },
      { value: 'none', label: 'Leave the components behind' },
    ])
  })

  it('never offers to move the components of a copy', () => {
    expect(componentModeOptions('copy')).toEqual([
      { value: 'copy', label: 'Copy the components along with it' },
      { value: 'none', label: 'Copy the outfit alone' },
    ])
  })
})
