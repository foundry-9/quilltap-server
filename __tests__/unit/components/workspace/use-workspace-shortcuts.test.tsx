/**
 * Workspace keyboard shortcuts: Primary+Alt (Cmd+Option on a Mac, Ctrl+Alt
 * elsewhere) tab navigation, close and split toggle, through the chord door
 * (`lib/keyboard/`) — inert while typing in a field. Tab stepping is on the
 * brackets; the arrows stay bound for the desktop app (#518).
 */

import { render, screen, act, fireEvent } from '@testing-library/react'
import { WorkspaceProvider, useWorkspace } from '@/components/providers/workspace-provider'
import { useWorkspaceShortcuts } from '@/components/workspace/useWorkspaceShortcuts'
import { getPaneState } from '@/lib/workspace/workspace-reducer'

function Harness() {
  useWorkspaceShortcuts()
  const { state, openTab } = useWorkspace()
  const ps = getPaneState(state, state.focusedPane)
  const activeKind = ps?.activeTabId ? state.tabs[ps.activeTabId]?.kind : '(none)'
  return (
    <div>
      <button onClick={() => openTab('aurora')}>aurora</button>
      <button onClick={() => openTab('prospero')}>prospero</button>
      <button onClick={() => openTab('scriptorium')}>scriptorium</button>
      <div data-testid="active">{activeKind}</div>
      <div data-testid="split">{state.panes.right ? 'split' : 'single'}</div>
      <div data-testid="left-count">{getPaneState(state, 'left')?.order.length}</div>
      <input data-testid="field" />
    </div>
  )
}

function renderHarness() {
  return render(
    <WorkspaceProvider>
      <Harness />
    </WorkspaceProvider>
  )
}

/** The physical key (`KeyboardEvent.code`) a US layout reports for each plain key. */
const CODE_FOR: Record<string, string> = {
  ArrowRight: 'ArrowRight',
  ArrowLeft: 'ArrowLeft',
  ']': 'BracketRight',
  '[': 'BracketLeft',
  w: 'KeyW',
  '\\': 'Backslash',
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [String(i + 1), `Digit${i + 1}`])),
}

/** Fire a Ctrl+Alt+<key> chord from a non-editable target (document.body). */
function chord(key: string, target: Element = document.body) {
  act(() => {
    fireEvent.keyDown(target, { key, code: CODE_FOR[key], ctrlKey: true, altKey: true, bubbles: true, cancelable: true })
  })
}

/**
 * Fire Cmd+Option+<physical key> the way a Mac does (#519): Option changes the
 * character, so `key` is the Option-layer symbol while `code` names the key.
 */
function macChord(key: string, code: string) {
  jest.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
  act(() => {
    fireEvent.keyDown(document.body, { key, code, metaKey: true, altKey: true, bubbles: true, cancelable: true })
  })
}

function openThree() {
  fireEvent.click(screen.getByText('aurora'))
  fireEvent.click(screen.getByText('prospero'))
  fireEvent.click(screen.getByText('scriptorium'))
}

describe('useWorkspaceShortcuts', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(() => jest.restoreAllMocks())

  it('cycles tabs next/previous in the focused pane with the brackets, wrapping', () => {
    renderHarness()
    openThree()
    // order = [home, aurora, prospero, scriptorium]; active = scriptorium
    expect(screen.getByTestId('active')).toHaveTextContent('scriptorium')

    chord(']') // wraps to home
    expect(screen.getByTestId('active')).toHaveTextContent('home')

    chord('[') // wraps back to scriptorium
    expect(screen.getByTestId('active')).toHaveTextContent('scriptorium')

    chord('[') // prospero
    expect(screen.getByTestId('active')).toHaveTextContent('prospero')
  })

  it('still steps with the arrows, the older chord the desktop app keeps (#518)', () => {
    renderHarness()
    openThree()
    chord('ArrowRight') // wraps to home
    expect(screen.getByTestId('active')).toHaveTextContent('home')
    chord('ArrowLeft') // back to scriptorium
    expect(screen.getByTestId('active')).toHaveTextContent('scriptorium')
  })

  it('jumps to the nth tab with a digit', () => {
    renderHarness()
    openThree()
    chord('1') // index 0 = home
    expect(screen.getByTestId('active')).toHaveTextContent('home')
    chord('2') // index 1 = aurora
    expect(screen.getByTestId('active')).toHaveTextContent('aurora')
  })

  it('does nothing while typing in a field', () => {
    renderHarness()
    openThree()
    const field = screen.getByTestId('field')
    chord(']', field)
    expect(screen.getByTestId('active')).toHaveTextContent('scriptorium')
  })

  it('toggles split and rejoins', () => {
    renderHarness()
    openThree()
    expect(screen.getByTestId('split')).toHaveTextContent('single')
    chord('\\') // split off the active tab
    expect(screen.getByTestId('split')).toHaveTextContent('split')
    chord('\\') // rejoin
    expect(screen.getByTestId('split')).toHaveTextContent('single')
  })

  it('closes the focused pane active tab', () => {
    renderHarness()
    openThree()
    expect(screen.getByTestId('left-count')).toHaveTextContent('4')
    chord('w')
    expect(screen.getByTestId('left-count')).toHaveTextContent('3')
  })

  describe('on a Mac, where Option changes the character (#519)', () => {
    it('Cmd+Option+] and [ step through the tabs', () => {
      renderHarness()
      openThree()
      macChord('‘', 'BracketRight')
      expect(screen.getByTestId('active')).toHaveTextContent('home')
      macChord('“', 'BracketLeft')
      expect(screen.getByTestId('active')).toHaveTextContent('scriptorium')
    })

    it('Ctrl+Option is not Cmd+Option', () => {
      renderHarness()
      openThree()
      jest.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
      act(() => {
        fireEvent.keyDown(document.body, { key: '∑', code: 'KeyW', ctrlKey: true, altKey: true, bubbles: true, cancelable: true })
      })
      expect(screen.getByTestId('left-count')).toHaveTextContent('4')
    })

    it('Cmd+Option+W closes the active tab', () => {
      renderHarness()
      openThree()
      macChord('∑', 'KeyW')
      expect(screen.getByTestId('left-count')).toHaveTextContent('3')
    })

    it('Cmd+Option+digit jumps to that tab', () => {
      renderHarness()
      openThree()
      macChord('¡', 'Digit1')
      expect(screen.getByTestId('active')).toHaveTextContent('home')
      macChord('™', 'Digit2')
      expect(screen.getByTestId('active')).toHaveTextContent('aurora')
    })

    it('Cmd+Option+backslash toggles the split', () => {
      renderHarness()
      openThree()
      macChord('«', 'Backslash')
      expect(screen.getByTestId('split')).toHaveTextContent('split')
      macChord('«', 'Backslash')
      expect(screen.getByTestId('split')).toHaveTextContent('single')
    })
  })

  it('ignores chords without the Alt namespace', () => {
    renderHarness()
    openThree()
    act(() => {
      fireEvent.keyDown(document.body, { key: ']', code: 'BracketRight', ctrlKey: true, bubbles: true })
    })
    expect(screen.getByTestId('active')).toHaveTextContent('scriptorium')
  })
})
