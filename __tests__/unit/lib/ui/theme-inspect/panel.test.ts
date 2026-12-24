/**
 * @jest-environment jsdom
 */
/**
 * Calliope's inspector panel: which side it stands on, and where it says a
 * token's value comes from.
 */

import { sideAwayFromEditor, sourceText } from '@/lib/ui/theme-inspect/panel'

function editor(left: number, width: number, height = 100) {
  const el = document.createElement('div')
  el.setAttribute('data-inspect-editor', '')
  el.getBoundingClientRect = () => ({ left, width, height }) as DOMRect
  document.body.appendChild(el)
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('sideAwayFromEditor', () => {
  const middle = window.innerWidth / 2

  it('stands across from the editor’s panel', () => {
    editor(middle + 10, 200)
    expect(sideAwayFromEditor()).toBe('left')
    document.body.innerHTML = ''
    editor(0, 200)
    expect(sideAwayFromEditor()).toBe('right')
  })

  it('judges by the panel’s middle', () => {
    editor(middle - 50, 200)
    expect(sideAwayFromEditor()).toBe('left')
  })

  it('passes over a panel that is not drawn', () => {
    editor(middle + 10, 0)
    editor(middle + 10, 200, 0)
    expect(sideAwayFromEditor()).toBeNull()
    editor(0, 200)
    expect(sideAwayFromEditor()).toBe('right')
  })
})

describe('sourceText', () => {
  const text = (trace: object) => sourceText(trace as never)

  it('says where a value comes from', () => {
    expect(text({ setByTheme: true, source: { kind: 'unset' } })).toBe('Set by this theme')
    expect(text({ source: { kind: 'choice', choiceLabel: 'Accent Colour' } })).toBe('Set by the accent colour choice')
    expect(text({ source: { kind: 'unset' } })).toBe('Left unset')
    expect(text({ source: { kind: 'default' } })).toBe('The house default')
    expect(text({})).toBe('The house default')
  })
})
