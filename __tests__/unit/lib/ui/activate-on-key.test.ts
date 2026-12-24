/**
 * Enter or Space on an element with `role="button"` clicks it; a key from a
 * child, or any other key, does nothing.
 */

import { activateOnKey } from '@/lib/ui/activate-on-key'

function press(key: string, fromChild = false) {
  const element = { click: jest.fn() }
  const preventDefault = jest.fn()
  activateOnKey({
    key,
    currentTarget: element as unknown as EventTarget,
    target: (fromChild ? {} : element) as EventTarget,
    preventDefault,
  })
  return { click: element.click, preventDefault }
}

describe('activateOnKey', () => {
  it.each(['Enter', ' '])('clicks on %j and keeps the page from scrolling', (key) => {
    const { click, preventDefault } = press(key)
    expect(click).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalled()
  })

  it.each(['Tab', 'a', 'Escape'])('ignores %j', (key) => {
    const { click, preventDefault } = press(key)
    expect(click).not.toHaveBeenCalled()
    expect(preventDefault).not.toHaveBeenCalled()
  })

  it('ignores a key pressed on a control inside the element', () => {
    const { click, preventDefault } = press('Enter', true)
    expect(click).not.toHaveBeenCalled()
    expect(preventDefault).not.toHaveBeenCalled()
  })

  it('does nothing harmful with no element', () => {
    expect(() =>
      activateOnKey({ key: 'Enter', target: null, currentTarget: null, preventDefault: () => {} }),
    ).not.toThrow()
  })
})
