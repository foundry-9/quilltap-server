/**
 * `useShortcut`: one document listener per call, `enabled` (a value or a
 * function asked at key time), editable targets skipped unless `inFields`,
 * dialogs skipped, `preventDefault` only when the handler acts, and the older
 * desktop chords still answering.
 */

import { render, fireEvent } from '@testing-library/react'
import { useShortcut, type UseShortcutOptions } from '@/lib/keyboard/use-shortcut'
import type { ShortcutId } from '@/lib/keyboard/shortcuts'

function Probe({ id, onFire, options, decline }: { id: ShortcutId; onFire: jest.Mock; options?: UseShortcutOptions; decline?: boolean }) {
  useShortcut(id, (e, match) => {
    onFire(match)
    if (decline) return false
  }, options)
  return (
    <div>
      <input data-testid="field" />
      <div contentEditable suppressContentEditableWarning data-testid="editor">x</div>
      <button data-testid="button">b</button>
      <div role="dialog">
        <button data-testid="in-dialog">d</button>
      </div>
    </div>
  )
}

function key(target: Element | Document, init: KeyboardEventInit): boolean {
  return fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init })
}

describe('useShortcut', () => {
  it('answers its chord and prevents the default', () => {
    const onFire = jest.fn()
    const { getByTestId } = render(<Probe id="salon.toggle-terminal" onFire={onFire} />)
    const notPrevented = key(getByTestId('button'), { key: '`', code: 'Backquote', ctrlKey: true })
    expect(onFire).toHaveBeenCalledWith(true)
    expect(notPrevented).toBe(false)
  })

  it('still answers the older desktop chord', () => {
    const onFire = jest.fn()
    render(<Probe id="salon.toggle-terminal" onFire={onFire} />)
    key(document.body, { key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true })
    expect(onFire).toHaveBeenCalledTimes(1)
  })

  it('leaves the default alone when the handler declines', () => {
    const onFire = jest.fn()
    render(<Probe id="salon.toggle-focus" onFire={onFire} decline />)
    const notPrevented = key(document.body, { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true })
    expect(onFire).toHaveBeenCalledTimes(1)
    expect(notPrevented).toBe(true)
  })

  it('answers in a field only when the entry is inFields', () => {
    const terminal = jest.fn()
    const exit = jest.fn()
    const { getAllByTestId } = render(
      <>
        <Probe id="salon.toggle-terminal" onFire={terminal} />
        <Probe id="salon.exit-focus" onFire={exit} />
      </>,
    )
    const field = getAllByTestId('field')[0]
    key(field, { key: '`', code: 'Backquote', ctrlKey: true })
    key(field, { key: 'Escape', code: 'Escape' })
    expect(terminal).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()
  })

  it('skips a key pressed inside a dialog (#304)', () => {
    const onFire = jest.fn()
    const { getByTestId } = render(<Probe id="salon.exit-focus" onFire={onFire} />)
    key(getByTestId('in-dialog'), { key: 'Escape', code: 'Escape' })
    expect(onFire).not.toHaveBeenCalled()
  })

  it('asks `enabled`, a value or a function, at key time', () => {
    const onFire = jest.fn()
    const { rerender } = render(<Probe id="salon.exit-focus" onFire={onFire} options={{ enabled: false }} />)
    key(document.body, { key: 'Escape' })
    expect(onFire).not.toHaveBeenCalled()

    let visible = false
    rerender(<Probe id="salon.exit-focus" onFire={onFire} options={{ enabled: () => visible }} />)
    key(document.body, { key: 'Escape' })
    expect(onFire).not.toHaveBeenCalled()
    visible = true
    key(document.body, { key: 'Escape' })
    expect(onFire).toHaveBeenCalledTimes(1)
  })

  it('removes its listener on unmount', () => {
    const onFire = jest.fn()
    const { unmount } = render(<Probe id="salon.exit-focus" onFire={onFire} />)
    unmount()
    key(document.body, { key: 'Escape' })
    expect(onFire).not.toHaveBeenCalled()
  })

  it('passes the digit of a Digit1-9 chord', () => {
    const onFire = jest.fn()
    render(<Probe id="workspace.go-to-tab" onFire={onFire} />)
    key(document.body, { key: '4', code: 'Digit4', ctrlKey: true, altKey: true })
    expect(onFire).toHaveBeenCalledWith({ digit: 4 })
  })
})
