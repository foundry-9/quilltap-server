/**
 * @jest-environment jsdom
 *
 * useHelpChatStreaming reading the help chat's frame stream: content, the
 * multi-character turn start, `done` handing back the saved message, the
 * links pulled from help_navigate / help_search results, a status clearing
 * stale text, and `chainComplete` / `error` ending the stream.
 */

import { act, renderHook } from '@testing-library/react'
import { encodeFrame, type StreamFrame } from '@/lib/chat/stream-frames'
import { useHelpChatStreaming } from '@/components/help-chat/hooks/useHelpChatStreaming'

jest.mock('@/lib/settings/registry', () => ({
  getSettingsCard: jest.fn(() => null),
  getSettingsGroup: jest.fn(() => null),
  resolveSettingsHref: jest.fn(() => null),
}))

function frameResponse(frames: StreamFrame[]) {
  const encoder = new TextEncoder()
  let i = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () =>
          i < frames.length ? { done: false, value: encodeFrame(encoder, frames[i++]) } : { done: true, value: undefined },
      }),
    },
  }
}

const done = (messageId: string): StreamFrame => ({
  kind: 'done',
  outcome: 'finished',
  messageId,
  usage: null,
  cacheUsage: null,
  attachmentResults: null,
  toolsExecuted: true,
})

beforeEach(() => {
  global.fetch = jest.fn()
})

describe('useHelpChatStreaming — frames', () => {
  it('streams two characters, collects links from tool results, and ends on chainComplete', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(
      frameResponse([
        { kind: 'toolsDetected', names: ['help_navigate', 'help_search'], arguments: [{}, {}] },
        { kind: 'status', status: { stage: 'tool_executing', message: 'Looking…' } },
        { kind: 'toolResult', index: 0, name: 'help_navigate', success: true, result: { url: '/aurora' } },
        {
          kind: 'toolResult',
          index: 1,
          name: 'help_search',
          success: true,
          result: JSON.stringify({ results: [{ url: '/prospero', title: 'Projects' }, { url: '/aurora' }, { url: 'https://elsewhere' }] }),
        },
        { kind: 'toolResult', index: 0, name: 'help_navigate', success: false, error: 'no page', result: null },
        { kind: 'content', text: 'Right this ' },
        { kind: 'content', text: 'way.' },
        done('m-1'),
        { kind: 'turnStart', participantId: 'p-2', characterName: 'Lorian', chainDepth: 1 },
        { kind: 'content', text: 'And here.' },
        done('m-2'),
        { kind: 'turnComplete', participantId: 'p-2', messageId: 'm-2', chainDepth: 1 },
        { kind: 'chainComplete', reason: 'cycle_complete', nextSpeakerId: null, chainDepth: 1 },
        { kind: 'content', text: 'never read' },
      ]),
    )
    const onMessageComplete = jest.fn()
    const { result } = renderHook(() => useHelpChatStreaming({ chatId: 'chat-1', onMessageComplete }))

    await act(async () => {
      await result.current.sendMessage('Where are the characters?')
    })

    expect(global.fetch).toHaveBeenCalledWith('/api/v1/help-chats/chat-1/messages', expect.objectContaining({ method: 'POST' }))
    expect(onMessageComplete.mock.calls).toEqual([['m-1'], ['m-2']])
    expect(result.current.streamingNavigationLinks).toEqual([{ url: '/aurora', label: 'Characters' }])
    expect(result.current.suggestedLinks).toEqual([{ url: '/prospero', label: 'Projects' }])
    expect(result.current.streamingParticipantId).toBe('p-2')
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.isExecutingTools).toBe(false)
    expect(result.current.streamingContent).toBe('')
    expect(result.current.error).toBeNull()
  })

  it('an error frame ends the stream with its message', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(
      frameResponse([
        { kind: 'content', text: 'Half a thought' },
        { kind: 'error', message: 'No help characters', errorType: 'fatal_error', details: '' },
      ]),
    )
    const { result } = renderHook(() => useHelpChatStreaming({ chatId: 'chat-1' }))

    await act(async () => {
      await result.current.sendMessage('Hello?')
    })

    expect(result.current.error).toBe('No help characters')
    expect(result.current.isStreaming).toBe(false)
  })
})
