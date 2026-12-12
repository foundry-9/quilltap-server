/**
 * Tab and browser titles come from what is shown (#470, #471).
 *
 * A Salon view pushes its chat's title onto its own tab (`useTabTitle`), so
 * two chat tabs no longer both read "Conversation"; the browser's title is
 * written once, from the focused pane's active tab, so a hidden chat that
 * stays mounted never owns it. `TabView` is mocked with a stand-in Salon view
 * that reads its chat title from a tiny store the test can rename through.
 */

import { act, fireEvent, screen, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { useWorkspace, WorkspaceProvider } from '@/components/providers/workspace-provider'
import { TabToolbarRegistryProvider } from '@/components/workspace/tab-toolbar'
import { WorkspaceHost } from '@/components/workspace/WorkspaceHost'
import { getPaneState } from '@/lib/workspace/workspace-reducer'

/** Chat titles by chat id, as the stand-in views' "query" sees them. */
const mockChatTitles: Record<string, string> = {}
const mockTitleListeners = new Set<() => void>()

jest.mock('@/components/workspace/TabView', () => {
  const React = require('react')
  const { WorkspaceTabProvider } = require('@/components/workspace/workspace-tab-context')
  const { useTabTitle } = require('@/components/workspace/useTabTitle')
  const { entityTabTitle } = require('@/lib/workspace/tab-meta')

  function StandInSalon({ chatId }: { chatId: string }) {
    const title: string | undefined = React.useSyncExternalStore(
      (listener: () => void) => {
        mockTitleListeners.add(listener)
        return () => mockTitleListeners.delete(listener)
      },
      () => mockChatTitles[chatId],
    )
    useTabTitle(title ? entityTabTitle('salon', title) : null)
    return React.createElement('div', null, `chat:${title ?? ''}`)
  }

  return {
    TabView: ({ tab, active }: { tab: { id: string; kind: string; payload?: { chatId?: string } }; active: boolean }) => {
      // Mount on first activation, then stay mounted (the real TabView's latch).
      const [everActive, setEverActive] = React.useState(active)
      if (active && !everActive) setEverActive(true)
      if (!everActive) return null
      return React.createElement(
        WorkspaceTabProvider,
        { tabId: tab.id },
        tab.kind === 'salon' ? React.createElement(StandInSalon, { chatId: tab.payload?.chatId ?? '' }) : null,
      )
    },
  }
})

function renameChat(chatId: string, title: string) {
  act(() => {
    mockChatTitles[chatId] = title
    for (const listener of mockTitleListeners) listener()
  })
}

function Controls() {
  const { openTab, state, setActive, splitTo, setFocusedPane } = useWorkspace()
  const tabOf = (chatId: string) =>
    Object.values(state.tabs).find((t) => (t.payload as { chatId?: string } | undefined)?.chatId === chatId)
  const home = Object.values(state.tabs).find((t) => t.kind === 'home')
  return (
    <div>
      <button onClick={() => openTab('salon', { chatId: 'c1' })}>open-c1</button>
      <button onClick={() => openTab('salon', { chatId: 'c2' })}>open-c2</button>
      <button onClick={() => openTab('aurora')}>open-aurora</button>
      <button onClick={() => home && setActive('left', home.id)}>show-home</button>
      <button onClick={() => { const t = tabOf('c2'); if (t) splitTo(t.id, 'right') }}>split-c2</button>
      <button onClick={() => setFocusedPane('left')}>focus-left</button>
      <button onClick={() => setFocusedPane('right')}>focus-right</button>
      <div data-testid="left-active">{getPaneState(state, 'left')?.activeTabId ?? ''}</div>
    </div>
  )
}

function renderHost() {
  return renderWithQuery(
    <WorkspaceProvider>
      <TabToolbarRegistryProvider>
        <Controls />
        <WorkspaceHost />
      </TabToolbarRegistryProvider>
    </WorkspaceProvider>,
  )
}

function stripTitles(): string[] {
  return screen.getAllByRole('tablist').flatMap((strip) =>
    within(strip).getAllByRole('tab').map((t) => t.textContent ?? ''),
  )
}

describe('workspace tab and browser titles', () => {
  const layoutTitle = 'Quilltap - AI Chat Platform'

  beforeEach(() => {
    window.localStorage.clear()
    for (const k of Object.keys(mockChatTitles)) delete mockChatTitles[k]
    mockChatTitles.c1 = 'The Lighthouse Keeper'
    mockChatTitles.c2 = 'Tea at the Observatory'
    document.title = layoutTitle
  })

  it('names each chat tab after its chat (#470)', () => {
    renderHost()
    fireEvent.click(screen.getByText('open-c1'))
    fireEvent.click(screen.getByText('open-c2'))
    expect(stripTitles()).toEqual(['Home', 'The Lighthouse Keeper', 'Tea at the Observatory'])
    const strip = screen.getByRole('tablist')
    expect(within(strip).getByRole('tab', { name: 'Tea at the Observatory' })).toHaveAttribute(
      'title',
      'Tea at the Observatory',
    )
  })

  it('the browser title follows the tab in front, not a hidden chat (#471)', () => {
    renderHost()
    expect(document.title).toBe('Quilltap')

    fireEvent.click(screen.getByText('open-c1'))
    expect(document.title).toBe('The Lighthouse Keeper — Quilltap')

    fireEvent.click(screen.getByText('open-c2'))
    expect(document.title).toBe('Tea at the Observatory — Quilltap')

    // Both chats stay mounted behind a list tab; neither owns the title.
    fireEvent.click(screen.getByText('open-aurora'))
    expect(document.title).toBe('Characters · Aurora — Quilltap')

    fireEvent.click(within(screen.getByRole('tablist')).getByRole('tab', { name: 'The Lighthouse Keeper' }))
    expect(document.title).toBe('The Lighthouse Keeper — Quilltap')

    fireEvent.click(screen.getByText('show-home'))
    expect(document.title).toBe('Quilltap')
  })

  it('in a split, the browser title is the focused pane\'s tab', () => {
    renderHost()
    fireEvent.click(screen.getByText('open-c1'))
    fireEvent.click(screen.getByText('open-c2'))
    fireEvent.click(screen.getByText('split-c2'))
    expect(document.title).toBe('Tea at the Observatory — Quilltap')

    fireEvent.click(screen.getByText('focus-left'))
    expect(document.title).toBe('The Lighthouse Keeper — Quilltap')

    fireEvent.click(screen.getByText('focus-right'))
    expect(document.title).toBe('Tea at the Observatory — Quilltap')
  })

  it('a rename updates the tab and the browser title', () => {
    renderHost()
    fireEvent.click(screen.getByText('open-c1'))
    fireEvent.click(screen.getByText('open-c2'))

    // Rename the chat in front, and the hidden one.
    renameChat('c2', 'Supper on the Airship')
    renameChat('c1', 'The Keeper Returns')
    expect(stripTitles()).toEqual(['Home', 'The Keeper Returns', 'Supper on the Airship'])
    expect(document.title).toBe('Supper on the Airship — Quilltap')
  })

  it('puts the tab title back when a navigation rewrites <title> (a pushed ?open= link)', async () => {
    renderHost()
    fireEvent.click(screen.getByText('open-c1'))
    expect(document.title).toBe('The Lighthouse Keeper — Quilltap')
    // What Next's metadata does on a navigation to /workspace?open=….
    await act(async () => {
      document.title = layoutTitle
      await Promise.resolve()
    })
    expect(document.title).toBe('The Lighthouse Keeper — Quilltap')
  })

  it('puts back the layout title when the workspace goes away', () => {
    const { unmount } = renderHost()
    fireEvent.click(screen.getByText('open-c1'))
    expect(document.title).toBe('The Lighthouse Keeper — Quilltap')
    unmount()
    expect(document.title).toBe(layoutTitle)
  })

  it('a restored static tab takes its title from the label table, and so does the browser title', () => {
    window.localStorage.setItem(
      'quilltap.workspace.layout',
      JSON.stringify({
        tabs: {
          s1: { id: 's1', kind: 'settings', title: 'The Foundry', icon: 'settings' },
          i1: { id: 'i1', kind: 'inventory', title: 'The Inventory', icon: 'inventory' },
        },
        panes: { left: { order: ['s1', 'i1'], activeTabId: 's1' }, right: null },
        focusedPane: 'left',
        splitRatio: 0.5,
      }),
    )
    renderHost()
    expect(stripTitles()).toEqual(['Settings · The Foundry', 'Inventory'])
    expect(document.title).toBe('Settings · The Foundry — Quilltap')
  })
})
