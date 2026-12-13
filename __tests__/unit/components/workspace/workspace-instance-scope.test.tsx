/**
 * The saved workspace layout is the instance's own (#663).
 *
 * Two instances served from one browser origin used to share one saved
 * layout, so one instance's chat tabs reopened in the other and loaded as
 * empty chats. The layout is now read only once the instance's id is known,
 * under a key scoped to it; an unscoped layout from before the fix is taken
 * over by the first instance that loads; and restored tabs whose chat this
 * instance lacks are closed after hydration.
 */

import { useEffect } from 'react'
import { act, waitFor } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { readScopedLayout, useWorkspace, WorkspaceProvider } from '@/components/providers/workspace-provider'
import { WorkspaceDeadChatTabs } from '@/components/workspace/WorkspaceDeadChatTabs'
import { serializeWorkspaceState, workspaceStorageKey } from '@/lib/workspace/workspace-persistence'
import type { WorkspaceState } from '@/lib/workspace/types'

const mockApiFetch = jest.fn()
jest.mock('@/lib/query/fetcher', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}))

const INSTANCE = 'inst-aaaa'

function savedLayout(): string {
  const state: WorkspaceState = {
    tabs: {
      home: { id: 'home', kind: 'home', title: 'Home', icon: 'home' },
      live: { id: 'live', kind: 'salon', title: 'Live', icon: 'chat', payload: { chatId: 'chat-live' } },
      gone: { id: 'gone', kind: 'salon', title: 'Gone', icon: 'chat', payload: { chatId: 'chat-gone' } },
      goneTerm: { id: 'goneTerm', kind: 'terminal', title: 'Term', icon: 'terminal', payload: { chatId: 'chat-gone' }, parentTabId: 'gone' },
    },
    panes: { left: { order: ['home', 'live', 'gone', 'goneTerm'], activeTabId: 'live' }, right: null },
    focusedPane: 'left',
    splitRatio: 0.5,
  } as unknown as WorkspaceState
  return serializeWorkspaceState(state)
}

let seen: ReturnType<typeof useWorkspace> | null = null
function Probe() {
  const workspace = useWorkspace()
  useEffect(() => {
    seen = workspace
  })
  return null
}

beforeEach(() => {
  window.localStorage.clear()
  mockApiFetch.mockReset()
  seen = null
})

describe('readScopedLayout', () => {
  it('reads the instance’s own layout when it has one', () => {
    window.localStorage.setItem(workspaceStorageKey(INSTANCE), 'own')
    window.localStorage.setItem(workspaceStorageKey(null), 'legacy')
    expect(readScopedLayout(window.localStorage, workspaceStorageKey(INSTANCE), INSTANCE)).toBe('own')
    expect(window.localStorage.getItem(workspaceStorageKey(null))).toBe('legacy')
  })

  it('takes over an unscoped layout once, so a second instance does not inherit it', () => {
    window.localStorage.setItem(workspaceStorageKey(null), 'legacy')
    expect(readScopedLayout(window.localStorage, workspaceStorageKey(INSTANCE), INSTANCE)).toBe('legacy')
    expect(window.localStorage.getItem(workspaceStorageKey(INSTANCE))).toBe('legacy')
    expect(window.localStorage.getItem(workspaceStorageKey(null))).toBeNull()
    expect(readScopedLayout(window.localStorage, workspaceStorageKey('inst-bbbb'), 'inst-bbbb')).toBeNull()
  })

  it('uses the unscoped key when the instance has no id', () => {
    window.localStorage.setItem(workspaceStorageKey(null), 'legacy')
    expect(readScopedLayout(window.localStorage, workspaceStorageKey(null), null)).toBe('legacy')
  })
})

describe('WorkspaceProvider scope', () => {
  it('does not hydrate until the instance’s id is known', async () => {
    window.localStorage.setItem(workspaceStorageKey(INSTANCE), savedLayout())
    const { rerender } = renderWithQuery(
      <WorkspaceProvider scopePending>
        <Probe />
      </WorkspaceProvider>,
    )
    await act(async () => {})
    expect(seen?.hydrated).toBe(false)
    expect(seen?.state.tabs.live).toBeUndefined()

    rerender(
      <WorkspaceProvider instanceId={INSTANCE}>
        <Probe />
      </WorkspaceProvider>,
    )
    await waitFor(() => expect(seen?.hydrated).toBe(true))
    expect(seen?.state.tabs.live).toBeDefined()
  })
})

describe('WorkspaceDeadChatTabs', () => {
  it('closes restored tabs whose chat is gone, children included', async () => {
    window.localStorage.setItem(workspaceStorageKey(INSTANCE), savedLayout())
    mockApiFetch.mockResolvedValue({ ids: ['chat-live'] })
    renderWithQuery(
      <WorkspaceProvider instanceId={INSTANCE}>
        <WorkspaceDeadChatTabs />
        <Probe />
      </WorkspaceProvider>,
    )
    await waitFor(() => expect(seen?.state.tabs.gone).toBeUndefined())
    expect(seen?.state.tabs.goneTerm).toBeUndefined()
    expect(seen?.state.tabs.live).toBeDefined()
    expect(mockApiFetch).toHaveBeenCalledTimes(1)
    expect(String(mockApiFetch.mock.calls[0][0])).toContain('action=existing')
  })

  it('closes nothing when the check fails', async () => {
    window.localStorage.setItem(workspaceStorageKey(INSTANCE), savedLayout())
    mockApiFetch.mockRejectedValue(new Error('offline'))
    renderWithQuery(
      <WorkspaceProvider instanceId={INSTANCE}>
        <WorkspaceDeadChatTabs />
        <Probe />
      </WorkspaceProvider>,
    )
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled())
    await act(async () => {})
    expect(seen?.state.tabs.gone).toBeDefined()
    expect(seen?.state.tabs.live).toBeDefined()
  })
})
