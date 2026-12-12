/**
 * Keep-alive guard (the core constraint): switching the active tab — and moving
 * a tab between panes — must NEVER unmount a tab's view. A streaming Salon would
 * otherwise lose its EventSource. We mock `TabView` with a per-tab mount counter
 * and assert every view mounts exactly once across activations and a split.
 * On a narrow viewport a split shows one pane at a time: the other pane's
 * views stay mounted, hidden, and the saved layout does not change.
 */

import { useWorkspace, WorkspaceProvider } from '@/components/providers/workspace-provider'
import { TabToolbarRegistryProvider } from '@/components/workspace/tab-toolbar'
import { WorkspaceHost } from '@/components/workspace/WorkspaceHost'
import { WorkspaceAddress } from '@/components/workspace/WorkspaceAddress'
import { useSearchParams } from 'next/navigation'
import { useNewChatModalOptional } from '@/components/providers/new-chat-provider'
import { act, render, screen, fireEvent, within } from '@testing-library/react'

const mockMountCounts: Record<string, number> = {}

jest.mock('next/navigation', () => ({
  ...jest.requireActual('next/navigation'),
  useSearchParams: jest.fn(),
}))
jest.mock('@/components/providers/new-chat-provider', () => ({
  useNewChatModalOptional: jest.fn(),
}))

jest.mock('@/components/workspace/TabView', () => {
  const React = require('react')
  return {
    TabView: ({ tab, visible }: { tab: { id: string; title: string }; visible: boolean }) => {
      React.useEffect(() => {
        mockMountCounts[tab.id] = (mockMountCounts[tab.id] ?? 0) + 1
      }, [tab.id])
      return React.createElement(
        'div',
        { 'data-view': tab.id, 'data-visible': String(visible) },
        `view:${tab.title}`,
      )
    },
  }
})

function Controls() {
  const { openTab, state, splitTo } = useWorkspace()
  const firstNonHome = Object.values(state.tabs).find((t) => t.kind !== 'home')
  const salon = Object.values(state.tabs).find((t) => t.kind === 'salon')
  return (
    <div>
      <button onClick={() => openTab('aurora')}>open-aurora</button>
      <button onClick={() => openTab('prospero')}>open-prospero</button>
      <button onClick={() => openTab('salon', { chatId: 'chat-1' })}>open-salon</button>
      <button onClick={() => firstNonHome && splitTo(firstNonHome.id, 'right')}>split-first</button>
      <button onClick={() => salon && splitTo(salon.id, 'right')}>split-salon</button>
      <output data-testid="layout">
        {`focused:${state.focusedPane} right:${state.panes.right ? state.panes.right.order.length : 'none'}`}
      </output>
    </div>
  )
}

/** A controllable viewport media query: `set(true)` narrows the window. */
function installMatchMedia(initial: boolean) {
  let matches = initial
  const listeners = new Set<() => void>()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) =>
      ({
        get matches() {
          return matches
        },
        media: query,
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
      }) as unknown as MediaQueryList,
  })
  return {
    set(next: boolean) {
      matches = next
      for (const fn of [...listeners]) fn()
    },
  }
}

function renderHost({ withAddress = false }: { withAddress?: boolean } = {}) {
  return render(
    <WorkspaceProvider>
      <TabToolbarRegistryProvider>
        {withAddress && <WorkspaceAddress />}
        <Controls />
        <WorkspaceHost />
      </TabToolbarRegistryProvider>
    </WorkspaceProvider>
  )
}

describe('WorkspaceHost keep-alive', () => {
  beforeEach(() => {
    for (const k of Object.keys(mockMountCounts)) delete mockMountCounts[k]
    window.localStorage.clear()
    jest.mocked(useSearchParams).mockImplementation(
      () => new URLSearchParams(window.location.search) as unknown as ReturnType<typeof useSearchParams>,
    )
    jest.mocked(useNewChatModalOptional).mockReturnValue(null)
  })

  it('never remounts a view when switching active tabs', () => {
    renderHost()

    fireEvent.click(screen.getByText('open-aurora'))
    fireEvent.click(screen.getByText('open-prospero'))

    // Switch back and forth a few times via the tab strip.
    const strip = screen.getByRole('tablist')
    fireEvent.click(within(strip).getByText('Characters · Aurora'))
    fireEvent.click(within(strip).getByText('Projects · Prospero'))
    fireEvent.click(within(strip).getByText('Characters · Aurora'))

    // Home + Aurora + Prospero each mounted exactly once.
    const counts = Object.values(mockMountCounts)
    expect(counts.length).toBe(3)
    expect(counts.every((c) => c === 1)).toBe(true)
  })

  it('keeps inactive tab views in the DOM (hidden, not unmounted)', () => {
    renderHost()
    fireEvent.click(screen.getByText('open-aurora'))
    fireEvent.click(screen.getByText('open-prospero'))

    // Aurora is now inactive but must still be present in the DOM.
    expect(screen.getByText('view:Characters · Aurora')).toBeInTheDocument()
    expect(screen.getByText('view:Projects · Prospero')).toBeInTheDocument()
  })

  it('does not remount a view when its tab is split into the other pane', () => {
    renderHost()
    fireEvent.click(screen.getByText('open-aurora'))
    const auroraId = Object.entries(mockMountCounts)[
      Object.entries(mockMountCounts).length - 1
    ][0]

    fireEvent.click(screen.getByText('split-first'))

    // The split moved a tab to a new pane; its view must not have remounted.
    expect(mockMountCounts[auroraId]).toBe(1)
  })

  it('never remounts a view while the address follows the tab switches', () => {
    window.history.replaceState(null, '', '/workspace')
    const replaceSpy = jest.spyOn(window.history, 'replaceState')
    try {
      renderHost({ withAddress: true })
      fireEvent.click(screen.getByText('open-aurora'))
      fireEvent.click(screen.getByText('open-prospero'))
      const strip = screen.getByRole('tablist')
      fireEvent.click(within(strip).getByText('Characters · Aurora'))
      expect(window.location.search).toBe('?open=aurora')
      fireEvent.click(within(strip).getByText('Projects · Prospero'))
      expect(window.location.search).toBe('?open=prospero')

      expect(replaceSpy).toHaveBeenCalledWith(null, '', '/workspace?open=aurora')
      const counts = Object.values(mockMountCounts)
      expect(counts.length).toBe(3)
      expect(counts.every((c) => c === 1)).toBe(true)
    } finally {
      replaceSpy.mockRestore()
    }
  })
  describe('on a narrow viewport', () => {
    const originalMatchMedia = window.matchMedia
    afterEach(() => {
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
    })

    const view = (title: string) => screen.getByText(`view:${title}`)
    const paneOf = (title: string) => view(title).closest('.qt-tab-pane') as HTMLElement
    const chrome = (pane: 'left' | 'right') =>
      document.querySelector(`.qt-workspace-pane-chrome[data-pane="${pane}"]`) as HTMLElement

    it('shows only the focused pane of a split, keeps the other mounted, and switches with the pane switch', () => {
      const media = installMatchMedia(true)
      renderHost()
      fireEvent.click(screen.getByText('open-aurora'))
      fireEvent.click(screen.getByText('open-salon'))
      fireEvent.click(screen.getByText('split-salon'))
      // Show the Salon's pane first, whichever pane the move focused.
      if (screen.getByTestId('layout').textContent?.startsWith('focused:left')) {
        fireEvent.mouseDown(paneOf('Conversation'))
      }
      expect(screen.getByTestId('layout')).toHaveTextContent('focused:right right:1')

      const grid = document.querySelector('.qt-workspace') as HTMLElement
      expect(grid.style.gridTemplateColumns).toBe('1fr')
      expect(chrome('left').style.display).toBe('none')
      expect(chrome('right').style.display).toBe('')
      expect(paneOf('Conversation').style.display).toBe('')
      expect(view('Conversation')).toHaveAttribute('data-visible', 'true')
      expect(paneOf('Characters · Aurora').style.display).toBe('none')
      expect(view('Characters · Aurora')).toHaveAttribute('data-visible', 'false')
      expect(document.querySelector('.qt-workspace-divider-cell')).toHaveStyle({ display: 'none' })

      // The pane switch ends the shown strip and names the other pane's tabs.
      const toggle = within(chrome('right')).getByRole('button', { name: /show the other pane \(2 tabs\)/i })
      expect(toggle).toHaveTextContent('Other pane · 2 tabs')
      fireEvent.click(toggle)

      expect(screen.getByTestId('layout')).toHaveTextContent('focused:left right:1')
      expect(chrome('left').style.display).toBe('')
      expect(chrome('right').style.display).toBe('none')
      expect(view('Characters · Aurora')).toHaveAttribute('data-visible', 'true')
      // The Salon in the hidden pane is still mounted, hidden, never remounted.
      expect(view('Conversation')).toBeInTheDocument()
      expect(view('Conversation')).toHaveAttribute('data-visible', 'false')
      expect(paneOf('Conversation').style.display).toBe('none')
      expect(within(chrome('left')).getByRole('button', { name: /show the other pane \(1 tab\)/i })).toBeInTheDocument()

      // Widening restores the split as it was saved; nothing remounted.
      act(() => media.set(false))
      expect(grid.style.gridTemplateColumns).not.toBe('1fr')
      expect(chrome('left').style.display).toBe('')
      expect(chrome('right').style.display).toBe('')
      expect(view('Characters · Aurora')).toHaveAttribute('data-visible', 'true')
      expect(view('Conversation')).toHaveAttribute('data-visible', 'true')
      expect(document.querySelector('.qt-narrow-pane-switch')).toBeNull()
      expect(screen.getByTestId('layout')).toHaveTextContent('right:1')
      expect(Object.values(mockMountCounts).every((c) => c === 1)).toBe(true)
    })

    it('draws no pane switch when the workspace is not split', () => {
      installMatchMedia(true)
      renderHost()
      fireEvent.click(screen.getByText('open-aurora'))
      expect(document.querySelector('.qt-narrow-pane-switch')).toBeNull()
      expect(view('Characters · Aurora')).toHaveAttribute('data-visible', 'true')
    })
  })
})
