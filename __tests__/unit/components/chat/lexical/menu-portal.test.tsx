/**
 * `MenuPortal` and the pointer: a list drawn under a pointer at rest keeps the
 * highlight the keyboard gave it (#831).
 */

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

import { MenuPortal } from '@/components/chat/lexical/typeahead/MenuPortal'

/** A pointer event over `element`, moved by `movementX`. jsdom gives none of its own. */
function pointer(type: 'mouseover' | 'mousemove', element: HTMLElement, movementX: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, { movementX: { value: movementX }, movementY: { value: 0 } })
  fireEvent(element, event)
}

describe('MenuPortal', () => {
  const onHighlight = jest.fn()
  const anchor = document.createElement('div')

  beforeEach(() => {
    onHighlight.mockClear()
    document.body.appendChild(anchor)
    render(
      <MenuPortal
        anchorElementRef={{ current: anchor }}
        rows={[{ key: 'roll', label: 'Roll dice' }, { key: 'd6', label: 'Roll a d6' }]}
        selectedIndex={0}
        onSelect={jest.fn()}
        onHighlight={onHighlight}
        emptyLabel="Nothing"
        listboxId="menu"
      />,
    )
  })
  afterEach(() => anchor.remove())

  it('leaves the highlight alone when a row comes to lie under a pointer at rest', () => {
    const row = screen.getByRole('option', { name: 'Roll a d6' })
    pointer('mouseover', row, 0)
    pointer('mousemove', row, 0)
    expect(onHighlight).not.toHaveBeenCalled()
  })

  it('highlights a row the pointer moves over, once', () => {
    pointer('mousemove', screen.getByRole('option', { name: 'Roll a d6' }), 3)
    expect(onHighlight).toHaveBeenCalledTimes(1)
    expect(onHighlight).toHaveBeenCalledWith(1)
    pointer('mousemove', screen.getByRole('option', { name: 'Roll dice' }), 3)
    expect(onHighlight).toHaveBeenCalledTimes(1)
  })
})
