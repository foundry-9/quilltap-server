/**
 * @jest-environment jsdom
 *
 * `fixedMenuPlacement` (`lib/ui/fixed-menu`).
 */

import { fixedMenuPlacement } from '@/lib/ui/fixed-menu'

function anchorAt(top: number, bottom: number, right = 900): HTMLButtonElement {
  const button = document.createElement('button')
  button.getBoundingClientRect = () =>
    ({ top, bottom, right, left: right - 24, width: 24, height: bottom - top, x: right - 24, y: top }) as DOMRect
  return button
}

beforeEach(() => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
})

describe('fixedMenuPlacement', () => {
  it('opens downward, right-aligned, when there is room below', () => {
    expect(fixedMenuPlacement(anchorAt(100, 124))).toEqual({
      position: 'fixed',
      right: 100,
      top: 128,
      maxHeight: 800 - 124 - 4,
      overflowY: 'auto',
    })
  })

  it('opens upward when the room below is short and above is longer', () => {
    const style = fixedMenuPlacement(anchorAt(700, 724))
    expect(style.bottom).toBe(800 - 700 + 4)
    expect(style.top).toBeUndefined()
    expect(style.maxHeight).toBe(696)
  })

  it('stays downward when short below but shorter still above', () => {
    const style = fixedMenuPlacement(anchorAt(100, 124), 2000)
    expect(style.top).toBe(128)
    expect(style.bottom).toBeUndefined()
  })

  it('keeps a minimum height and a gap from the right edge', () => {
    const style = fixedMenuPlacement(anchorAt(770, 790, 1000))
    expect(style.right).toBe(4)
    expect(style.maxHeight).toBeGreaterThanOrEqual(120)
  })
})

describe('fixedMenuPlacement aligned to the start (#464)', () => {
  it('left-aligns the menu to its button instead of right-aligning it', () => {
    const style = fixedMenuPlacement(anchorAt(100, 124, 300), undefined, 'start')
    expect(style.left).toBe(276)
    expect(style.right).toBeUndefined()
    expect(style.top).toBe(128)
  })

  it('keeps a gap from the left edge', () => {
    const style = fixedMenuPlacement(anchorAt(100, 124, 10), undefined, 'start')
    expect(style.left).toBe(4)
  })
})

describe('fixedMenuPlacement inside an ancestor that captures position: fixed', () => {
  it('places the menu against a backdrop-filtered ancestor, not the viewport', () => {
    const header = document.createElement('div')
    header.style.backdropFilter = 'blur(8px)'
    header.getBoundingClientRect = () =>
      ({ top: 50, left: 200, right: 950, bottom: 250, width: 750, height: 200, x: 200, y: 50 }) as DOMRect
    Object.defineProperty(header, 'clientWidth', { configurable: true, value: 750 })
    Object.defineProperty(header, 'clientHeight', { configurable: true, value: 200 })
    const button = anchorAt(100, 124, 900)
    header.appendChild(button)
    document.body.appendChild(header)
    try {
      // jsdom does not know backdrop-filter; report it the way a browser would.
      const real = window.getComputedStyle
      const spy = jest.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
        const style = real(el)
        if (el === header) return { ...style, backdropFilter: 'blur(8px)' } as CSSStyleDeclaration
        return style
      })
      const style = fixedMenuPlacement(button)
      spy.mockRestore()
      // The button's right edge sits 50px inside the header's; its bottom 74px below the header's top.
      expect(style.right).toBe(50)
      expect(style.top).toBe(124 + 4 - 50)
    } finally {
      header.remove()
    }
  })
})
