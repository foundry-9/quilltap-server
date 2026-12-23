/**
 * A line that was stopped closes a moment after it. The room may have been
 * resumed by then, and its closing frame must not say that the room is paused.
 */

import { renderHook, act } from '@testing-library/react'

import { useSSEStreaming } from '@/app/salon/[id]/hooks/useSSEStreaming'
import { showInfoToast } from '@/lib/toast'
import type { StreamFrame } from '@/lib/chat/stream-frames'

jest.mock('@/lib/toast', () => ({
  showSuccessToast: jest.fn(),
  showErrorToast: jest.fn(),
  showWarningToast: jest.fn(),
  showInfoToast: jest.fn(),
}))

jest.mock('@/components/layout/queue-status-badges', () => ({
  notifyQueueChange: jest.fn(),
}))

const PAUSED: StreamFrame = { kind: 'chainComplete', reason: 'paused', nextSpeakerId: null, chainDepth: 0, paused: true }

/** Sends a line whose stream closes, with the room's word that it is paused, only when `close` is called. */
function speaking() {
  let close = () => {}
  const closed = new Promise<void>((resolve) => { close = resolve })
  let sent = false
  const body = {
    getReader: () => ({
      async read() {
        if (sent) return { done: true, value: undefined }
        await closed
        sent = true
        return { done: false, value: new TextEncoder().encode(`data: ${JSON.stringify(PAUSED)}\n\n`) }
      },
      releaseLock() {},
      cancel: async () => {},
    }),
  }
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) =>
    String(url).includes('stop-turn') ? { ok: true, json: async () => ({ stopped: 1 }) } : { ok: true, body },
  )
  const inputRef = {
    current: { focus: jest.fn(), offerCaret: jest.fn(), scrollIntoView: jest.fn(), getMarkdown: () => '', setMarkdown: jest.fn(), prependText: jest.fn(), getEditor: () => null },
  }
  const { result } = renderHook(() =>
    useSSEStreaming({
      chatId: 'chat-1',
      setMessages: jest.fn(),
      isMultiChar: true,
      hasActiveCharacters: true,
      participantsAsBase: [{ id: 'seat-ada', type: 'CHARACTER', controlledBy: 'user', status: 'active', isActive: true }],
      // The room has been resumed, or was never paused.
      isPaused: false,
      setRespondingParticipantId: jest.fn(),
      activeTypingParticipantId: null,
      impersonatingParticipantIds: [],
      fetchChat: jest.fn(async () => {}),
      clearProvisionalMessages: jest.fn(),
      scrollOnUserMessage: jest.fn(),
      scrollOnStreamComplete: jest.fn(),
      setAttachedFiles: jest.fn(),
      inputRef: inputRef as never,
      getFirstCharacterParticipant: () => ({ id: 'participant-1' }) as never,
      setPauseState: jest.fn(),
    } as never),
  )
  const send = () => result.current.sendMessage(null, 'Good evening.', jest.fn(), [], [], jest.fn(), jest.fn(), jest.fn())
  return { result, send, close }
}

describe('useSSEStreaming: the closing frame of a line', () => {
  beforeEach(() => { jest.clearAllMocks() })

  it('says that the room is paused, when nobody here paused it', async () => {
    const { send, close } = speaking()
    await act(async () => { close(); await send() })
    expect(showInfoToast).toHaveBeenCalledWith('Auto-responses are paused. Press Resume in the sidebar to let the others answer.')
  })

  it('says nothing of it when the line was stopped', async () => {
    const { result, send, close } = speaking()
    let sending: Promise<unknown> = Promise.resolve()
    await act(async () => { sending = send(); await Promise.resolve() })
    await act(async () => { await result.current.stopStreaming() })
    await act(async () => { close(); await sending })
    expect(jest.mocked(showInfoToast).mock.calls.map(([said]) => said)).toEqual(['Stopped. The floor is yours, and the room is paused.'])
  })
})
