/**
 * A typeahead option's id, and whether the pointer (not the list) moved.
 */

import { pointerMoved, typeaheadOptionId } from '@/lib/ui/typeahead'

describe('typeaheadOptionId', () => {
  it('names an option by its list and place', () => {
    expect(typeaheadOptionId('menu', 0)).toBe('menu-option-0')
    expect(typeaheadOptionId('menu', 3)).toBe('menu-option-3')
  })
})

describe('pointerMoved', () => {
  it('is false for a pointer at rest', () => {
    expect(pointerMoved({ movementX: 0, movementY: 0 })).toBe(false)
  })

  it.each([
    { movementX: 1, movementY: 0 },
    { movementX: 0, movementY: -2 },
  ])('is true for %j', (event) => {
    expect(pointerMoved(event)).toBe(true)
  })
})
