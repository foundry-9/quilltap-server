/**
 * The help chat knows which page the user is on inside the workspace (#247):
 * the focused pane's active tab, not the always-`/workspace` pathname, and a
 * tab switch with a help chat open updates the chat's context once.
 *
 * `openHelpTopic` (S13.P6) opens the dialog with a page request whose nonce is
 * new every time, and keeps an open dialog's conversation.
 */

import React from 'react'
import { act, render, screen } from '@testing-library/react'
import {
  HelpChatProvider,
  HelpChatWorkspaceBridge,
  useHelpChat,
} from '@/components/providers/help-chat-provider'

let mockPathname = '/workspace'
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }))

// One stable result: a fresh object per render would re-run the provider's
// eligibility sync on every render.
jest.mock('@tanstack/react-query', () => {
  const result = { data: { characters: [] }, isPending: false, refetch: () => Promise.resolve() }
  return { useQuery: () => result }
})

type MockTab = { id: string; kind: string; payload?: unknown; title: string }
let mockWorkspace: {
  hydrated: boolean
  state: { tabs: Record<string, MockTab>; panes: { left: { order: string[]; activeTabId: string | null } }; focusedPane: 'left' }
} | null = null
jest.mock('@/components/providers/workspace-provider', () => ({
  useWorkspaceOptional: () => mockWorkspace,
}))

function workspaceWith(tab: MockTab) {
  return {
    hydrated: true,
    state: {
      tabs: { [tab.id]: tab },
      panes: { left: { order: [tab.id], activeTabId: tab.id } },
      focusedPane: 'left' as const,
    },
  }
}

const latestRef: { current: ReturnType<typeof useHelpChat> | null } = { current: null }
function Probe() {
  const helpChat = useHelpChat()
  React.useEffect(() => {
    latestRef.current = helpChat
  })
  return <div data-testid="url">{helpChat.currentPageUrl}</div>
}

function tree() {
  return (
    <HelpChatProvider>
      <HelpChatWorkspaceBridge />
      <Probe />
    </HelpChatProvider>
  )
}

beforeEach(() => {
  mockPathname = '/workspace'
  mockWorkspace = null
  latestRef.current = null
  localStorage.clear()
  global.fetch = jest.fn(async () => new Response('{}')) as unknown as typeof fetch
  jest.spyOn(console, 'debug').mockImplementation(() => {})
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('HelpChatProvider inside the workspace', () => {
  it('reports the focused tab as the current page', () => {
    mockWorkspace = workspaceWith({ id: 't1', kind: 'settings', payload: { section: 'api-keys' }, title: 'S' })
    render(tree())
    expect(screen.getByTestId('url')).toHaveTextContent('/settings?section=api-keys')
  })

  it('falls back to the pathname outside the workspace', () => {
    mockPathname = '/setup'
    mockWorkspace = workspaceWith({ id: 't1', kind: 'settings', title: 'S' })
    render(tree())
    expect(screen.getByTestId('url')).toHaveTextContent('/setup')
  })

  it('updates an open help chat once when the tab changes', () => {
    mockWorkspace = workspaceWith({ id: 't1', kind: 'settings', title: 'S' })
    const { rerender } = render(tree())
    act(() => latestRef.current!.openHelpChat())
    act(() => latestRef.current!.setCurrentChatId('help-1'))
    ;(global.fetch as jest.Mock).mockClear()

    mockWorkspace = workspaceWith({ id: 't2', kind: 'salon', payload: { chatId: 'c9' }, title: 'C' })
    rerender(tree())

    expect(screen.getByTestId('url')).toHaveTextContent('/salon/c9')
    expect(global.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toBe('/api/v1/help-chats/help-1?action=update-context')
    expect(JSON.parse(init.body)).toEqual({ pageUrl: '/salon/c9' })
  })
})

describe('openHelpTopic', () => {
  it('opens the dialog with the page asked for', () => {
    render(tree())
    expect(latestRef.current!.helpTopicRequest).toBeNull()
    act(() => latestRef.current!.openHelpTopic('settings'))
    expect(latestRef.current!.isOpen).toBe(true)
    expect(latestRef.current!.helpTopicRequest).toEqual({ slug: 'settings', nonce: expect.any(Number) })
  })

  it('gives the same page asked for twice a new nonce', () => {
    render(tree())
    act(() => latestRef.current!.openHelpTopic('themes'))
    const first = latestRef.current!.helpTopicRequest!
    act(() => latestRef.current!.openHelpTopic('themes'))
    const second = latestRef.current!.helpTopicRequest!
    expect(second.slug).toBe('themes')
    expect(second.nonce).not.toBe(first.nonce)
  })

  it('keeps the conversation of a dialog that is already open', () => {
    render(tree())
    act(() => latestRef.current!.openHelpChat())
    act(() => latestRef.current!.setCurrentChatId('help-7'))
    act(() => latestRef.current!.openHelpTopic('chats'))
    expect(latestRef.current!.currentChatId).toBe('help-7')
    expect(latestRef.current!.helpTopicRequest?.slug).toBe('chats')
  })

  it('drops the request when the dialog closes or opens without a page', () => {
    render(tree())
    act(() => latestRef.current!.openHelpTopic('settings'))
    act(() => latestRef.current!.closeHelpChat())
    expect(latestRef.current!.isOpen).toBe(false)
    expect(latestRef.current!.helpTopicRequest).toBeNull()

    act(() => latestRef.current!.openHelpTopic('settings'))
    act(() => latestRef.current!.openHelpChat())
    expect(latestRef.current!.helpTopicRequest).toBeNull()
  })
})
