/**
 * @jest-environment jsdom
 */
/**
 * The one listener behind a registry shortcut: `enabled` asked at key time,
 * editable targets skipped unless the entry is `inFields`, dialogs skipped,
 * `preventDefault` only when the handler acts, and the older desktop chords
 * still answering.
 */

import { listenForShortcut, type ShortcutHandler, type ShortcutOptions } from '@/lib/keyboard/shortcut-listener'
import type { ShortcutId } from '@/lib/keyboard/shortcuts'

const stops: Array<() => void> = []

function listen(id: ShortcutId, handler: ShortcutHandler = jest.fn(), options: ShortcutOptions = {}) {
  const current = { handler, options }
  const stop = listenForShortcut(id, () => current)
  stops.push(stop)
  return { current, stop }
}

/** Dispatch a keydown; answers true when the default was prevented. */
function key(target: EventTarget, init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

const TERMINAL: KeyboardEventInit = { key: '`', code: 'Backquote', ctrlKey: true }
const ESCAPE: KeyboardEventInit = { key: 'Escape', code: 'Escape' }

beforeEach(() => {
  document.body.innerHTML =
    '<button id="b">b</button><input id="field"><div contenteditable="true"><span id="editor">x</span></div>' +
    '<div role="dialog"><button id="in-dialog">d</button></div>'
})
afterEach(() => stops.splice(0).forEach((stop) => stop()))

const el = (id: string) => document.getElementById(id)!

describe('listenForShortcut', () => {
  it('answers its chord, hands over the event, and prevents the default', () => {
    const handler = jest.fn()
    listen('salon.toggle-terminal', handler)
    expect(key(el('b'), TERMINAL)).toBe(true)
    expect(handler).toHaveBeenCalledWith(expect.any(KeyboardEvent), true)
  })

  it('leaves another key alone', () => {
    const handler = jest.fn()
    listen('salon.toggle-terminal', handler)
    expect(key(el('b'), { key: 'q', code: 'KeyQ', ctrlKey: true })).toBe(false)
    expect(handler).not.toHaveBeenCalled()
  })

  it('still answers the older desktop chord', () => {
    const handler = jest.fn()
    listen('salon.toggle-terminal', handler)
    key(document.body, { key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('leaves the default alone when the handler declines', () => {
    const handler = jest.fn(() => false)
    listen('salon.toggle-terminal', handler)
    expect(key(el('b'), TERMINAL)).toBe(false)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('answers while typing only when the entry is inFields', () => {
    const terminal = jest.fn()
    const exit = jest.fn()
    listen('salon.toggle-terminal', terminal)
    listen('salon.exit-focus', exit)
    for (const id of ['field', 'editor']) {
      key(el(id), TERMINAL)
      key(el(id), ESCAPE)
    }
    expect(terminal).toHaveBeenCalledTimes(2)
    expect(exit).not.toHaveBeenCalled()
    key(el('b'), ESCAPE)
    expect(exit).toHaveBeenCalledTimes(1)
  })

  it('skips a key pressed inside a dialog (#304)', () => {
    const handler = jest.fn()
    listen('salon.exit-focus', handler)
    key(el('in-dialog'), ESCAPE)
    expect(handler).not.toHaveBeenCalled()
  })

  it('asks `enabled`, a value or a function, at key time', () => {
    const handler = jest.fn()
    const { current } = listen('salon.exit-focus', handler, { enabled: false })
    key(document.body, ESCAPE)
    let visible = false
    current.options = { enabled: () => visible }
    key(document.body, ESCAPE)
    expect(handler).not.toHaveBeenCalled()
    visible = true
    key(document.body, ESCAPE)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('uses the handler in force at key time', () => {
    const first = jest.fn()
    const second = jest.fn()
    const { current } = listen('salon.exit-focus', first)
    current.handler = second
    key(document.body, ESCAPE)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('stops when told', () => {
    const handler = jest.fn()
    const { stop } = listen('salon.exit-focus', handler)
    stop()
    key(document.body, ESCAPE)
    expect(handler).not.toHaveBeenCalled()
  })

  it('passes the digit of a Digit1-9 chord', () => {
    const handler = jest.fn()
    listen('workspace.go-to-tab', handler)
    key(document.body, { key: '4', code: 'Digit4', ctrlKey: true, altKey: true })
    expect(handler).toHaveBeenCalledWith(expect.any(KeyboardEvent), { digit: 4 })
  })
})
