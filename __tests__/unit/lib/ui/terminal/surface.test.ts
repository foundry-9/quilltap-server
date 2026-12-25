/**
 * @jest-environment jsdom
 */
/**
 * The terminal's drawing-free parts: F6 moving focus out, the theme read from
 * the `--qt-terminal-*` variables, and the closing line.
 */

import { getTerminalTheme, moveFocusOutOf, sessionEndedLine } from '@/lib/ui/terminal/surface'

const $ = (id: string) => document.getElementById(id) as HTMLElement
const focused = () => document.activeElement?.id ?? ''

beforeEach(() => {
  document.documentElement.removeAttribute('style')
  document.body.innerHTML = `
    <button id="first">1</button><button id="before">2</button><button id="hiddenBefore">h</button>
    <div id="term"><textarea id="inner"></textarea></div>
    <button id="off" disabled>d</button><button id="hiddenAfter">h</button><a id="after" href="#x">3</a><input id="last">`
  for (const el of Array.from(document.querySelectorAll('button, textarea, a, input'))) {
    Object.defineProperty(el, 'offsetParent', { value: el.id.startsWith('hidden') ? null : document.body })
  }
})

describe('moveFocusOutOf', () => {
  it('goes to the next visible control outside the terminal', () => {
    $('inner').focus()
    moveFocusOutOf($('term'), 1)
    expect(focused()).toBe('after')
  })

  it('or to the one just before it', () => {
    $('inner').focus()
    moveFocusOutOf($('term'), -1)
    expect(focused()).toBe('before')
  })

  it('lets go of focus when there is nowhere to go', () => {
    for (const id of ['after', 'last']) $(id).remove()
    $('inner').focus()
    moveFocusOutOf($('term'), 1)
    expect(focused()).toBe('')
  })

  it('does nothing without a container', () => {
    $('inner').focus()
    moveFocusOutOf(null, 1)
    expect(focused()).toBe('inner')
  })
})

const VARS: Record<string, string> = {
  background: 'bg',
  foreground: 'fg',
  cursor: 'cursor',
  selectionBackground: 'selection',
  ...Object.fromEntries(
    ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].flatMap((c) => [
      [c, `ansi-${c}`],
      [`bright${c[0].toUpperCase()}${c.slice(1)}`, `ansi-bright-${c}`],
    ]),
  ),
}
const OPTIONAL_VARS: Record<string, string> = {
  cursorAccent: 'cursor-accent',
  selectionForeground: 'selection-fg',
  selectionInactiveBackground: 'selection-inactive',
  scrollbarSliderBackground: 'scrollbar',
  scrollbarSliderHoverBackground: 'scrollbar-hover',
  scrollbarSliderActiveBackground: 'scrollbar-active',
}

describe('getTerminalTheme', () => {
  it('reads each colour from its variable', () => {
    const all = { ...VARS, ...OPTIONAL_VARS }
    for (const name of Object.values(all)) {
      document.documentElement.style.setProperty(`--qt-terminal-${name}`, ` v-${name} `)
    }
    const expected = Object.fromEntries(Object.entries(all).map(([key, name]) => [key, `v-${name}`]))
    expect(getTerminalTheme()).toEqual(expected)
  })

  it('paints unset colours black and leaves the optional ones to xterm', () => {
    const theme = getTerminalTheme() as Record<string, string | undefined>
    for (const key of Object.keys(VARS)) expect(theme[key]).toBe('#000000')
    for (const key of Object.keys(OPTIONAL_VARS)) expect(theme[key]).toBeUndefined()
  })

})

describe('sessionEndedLine', () => {
  it('names the signal, else the exit code, else unknown', () => {
    expect(sessionEndedLine({ code: 0 })).toBe('\r\n[session ended — exit code 0]\r\n')
    expect(sessionEndedLine({ code: null, signal: 'SIGTERM' })).toBe('\r\n[session ended — signal SIGTERM]\r\n')
    expect(sessionEndedLine({ code: null })).toBe('\r\n[session ended — exit code unknown]\r\n')
    expect(sessionEndedLine(null)).toBe('\r\n[session ended — exit code unknown]\r\n')
  })
})
