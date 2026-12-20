/**
 * The shared terminal controls tell the Salon when the PTY exits
 * (`quilltap:terminal-exited`), so the transcript refreshes. The server sends
 * `exit` and then closes the socket, which the session hook reports as
 * `error`; when both land in one render the state never reads `exited`, so
 * the exit record has to decide (#780's live check found the event missing).
 */

import { renderHook } from '@testing-library/react'

import { useTerminalEmbedControls } from '@/components/terminal/useTerminalEmbedControls'

const mockSession = { state: 'live' as string, exitInfo: null as null | { code: number | null }, meta: null }
jest.mock('@/hooks/useTerminalSession', () => ({ useTerminalSession: () => mockSession }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => '/workspace' }))
jest.mock('@/components/chat/hooks/useTerminalMode', () => ({
  useTerminalModeContext: () => ({ terminalMode: 'normal', activeTerminalSessionId: null }),
}))
jest.mock('@/components/providers/workspace-provider', () => ({ useWorkspaceOptional: () => null }))
jest.mock('@/components/workspace/workspace-tab-context', () => ({ useWorkspaceTabId: () => null }))

describe('useTerminalEmbedControls exit', () => {
  let events: Array<{ chatId: string; sessionId: string }>
  const listen = (e: Event) => events.push((e as CustomEvent).detail)

  beforeEach(() => {
    events = []
    mockSession.state = 'live'
    mockSession.exitInfo = null
    window.addEventListener('quilltap:terminal-exited', listen)
  })
  afterEach(() => window.removeEventListener('quilltap:terminal-exited', listen))

  it('reports the exit once when the close arrives with it as an error', () => {
    const { result, rerender } = renderHook(() => useTerminalEmbedControls('pty-1', 'chat-1'))
    expect(result.current.exited).toBe(false)
    expect(events).toHaveLength(0)

    mockSession.state = 'error'
    mockSession.exitInfo = { code: 0 }
    rerender()
    expect(result.current.exited).toBe(true)
    expect(events).toEqual([{ chatId: 'chat-1', sessionId: 'pty-1' }])

    rerender()
    expect(events).toHaveLength(1)
  })

  it('does not report a connection error with no exit as an exit', () => {
    const { result, rerender } = renderHook(() => useTerminalEmbedControls('pty-1', 'chat-1'))
    mockSession.state = 'error'
    rerender()
    expect(result.current.exited).toBe(false)
    expect(events).toHaveLength(0)
  })
})
