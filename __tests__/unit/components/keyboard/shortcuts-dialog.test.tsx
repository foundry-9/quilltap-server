/**
 * `?` opens the shortcuts list (`shortcuts.show`), and only outside a text
 * field: typed into an input, a text area, the Lexical composer or any other
 * editable text it is just a question mark.
 */

import { ShortcutsDialogHost } from '@/components/keyboard/ShortcutsDialog'

import { render, screen, fireEvent, within, act } from '@testing-library/react'

function setPlatform(platform: string): jest.SpyInstance {
  return jest.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform)
}

function pressQuestion(target: Element | Document): boolean {
  let notPrevented = true
  act(() => {
    notPrevented = fireEvent.keyDown(target, { key: '?', code: 'Slash', shiftKey: true, bubbles: true, cancelable: true })
  })
  return notPrevented
}

function Page() {
  return (
    <div>
      <ShortcutsDialogHost />
      <input aria-label="Search" />
      <textarea aria-label="Notes" />
      <div contentEditable suppressContentEditableWarning aria-label="Composer" role="textbox">
        <p>hello</p>
      </div>
    </div>
  )
}

describe('the shortcuts dialog', () => {
  afterEach(() => jest.restoreAllMocks())

  it('opens on ? from the page and lists the registry', () => {
    render(<Page />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pressQuestion(document.body)).toBe(false)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Keyboard Shortcuts')).toBeInTheDocument()
    expect(within(dialog).getAllByText('Open or close Terminal Mode')).toHaveLength(2)
    expect(within(dialog).getByText('Older shortcuts in the desktop app')).toBeInTheDocument()
  })

  it.each([
    ['an input', 'Search'],
    ['a text area', 'Notes'],
    ['editable text (the composer)', 'Composer'],
  ])('types a question mark in %s and opens nothing', (_label, name) => {
    render(<Page />)
    const field = screen.getByLabelText(name)
    expect(pressQuestion(field)).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('also ignores ? from a paragraph inside editable text', () => {
    render(<Page />)
    const paragraph = screen.getByText('hello')
    expect(pressQuestion(paragraph)).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it("shows a Mac's keys on a Mac", () => {
    setPlatform('MacIntel')
    render(<Page />)
    pressQuestion(document.body)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Cmd+Option+W')).toBeInTheDocument()
    expect(within(dialog).getByText('Control+`')).toBeInTheDocument()
  })

  it('shows Ctrl and Alt elsewhere', () => {
    setPlatform('Win32')
    render(<Page />)
    pressQuestion(document.body)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Ctrl+Alt+W')).toBeInTheDocument()
    expect(within(dialog).getByText('Ctrl+Shift+T')).toBeInTheDocument()
  })
})
