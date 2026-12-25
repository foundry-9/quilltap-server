/**
 * @jest-environment jsdom
 */

/** Where the inspector's outline goes, which classes are hooks, and what it leaves alone. */

import { boxOf, isHookClass, outsideInspector } from '@/lib/ui/theme-inspect/inspect-mode'
import { HOOKS } from '@/lib/themes/hooks'

describe('boxOf', () => {
  it('takes the element’s place on the window', () => {
    const el = document.createElement('div')
    el.getBoundingClientRect = () => ({ top: 1, left: 2, width: 3, height: 4, right: 5, bottom: 5 }) as DOMRect
    expect(boxOf(el)).toEqual({ top: 1, left: 2, width: 3, height: 4 })
  })
})

describe('isHookClass', () => {
  it('knows the catalogued hooks only', () => {
    expect(isHookClass(HOOKS[0].className)).toBe(true)
    expect(isHookClass('no-such-hook')).toBe(false)
  })
})

describe('outsideInspector', () => {
  const probe = (html: string) => {
    document.body.innerHTML = html
    return outsideInspector(document.getElementById('x')!)
  }

  it('is true for the app proper', () => {
    expect(probe('<div><span id="x"></span></div>')).toBe(true)
  })

  it('is false for the inspector and for a gallery stage', () => {
    expect(probe('<div data-inspect-ignore><span id="x"></span></div>')).toBe(false)
    expect(probe('<div data-specimen-stage><span id="x"></span></div>')).toBe(false)
  })

  it('is true for a part offered back to inspection inside an ignored one', () => {
    expect(probe('<div data-inspect-ignore><div data-inspect-target><span id="x"></span></div></div>')).toBe(true)
  })
})
