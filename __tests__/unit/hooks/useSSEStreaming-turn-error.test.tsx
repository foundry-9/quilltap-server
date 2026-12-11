/**
 * The inline turn error (S13.P4): a failed send used to leave nothing in the
 * transcript but a toast that vanished. The reason is now kept with the chat
 * for the saved user line that offers Resend, whenever that row reaches the
 * transcript; it clears on the next send and when the chat changes, and a send
 * handed back to the composer (or never saved) gets the toast only.
 */

import { renderHook, act } from '@testing-library/react'

import { useSSEStreaming } from '@/app/salon/[id]/hooks/useSSEStreaming'
import { canResendMessage } from '@/app/salon/[id]/hooks/resend-target'
import type { Message } from '@/components/chat/types'
import { showErrorToast } from '@/lib/toast'
import type { StreamFrame } from '@/lib/chat/stream-frames'
import { doneFrame } from '../../helpers/salon-stream-golden'

jest.mock('@/lib/toast', () => ({
  showSuccessToast: jest.fn(),
  showErrorToast: jest.fn(),
  showWarningToast: jest.fn(),
  showInfoToast: jest.fn(),
}))

jest.mock('@/components/layout/queue-status-badges', () => ({
  notifyQueueChange: jest.fn(),
}))

const TEXT = 'Shall we take the airship to Lisbon?'

function frame(event: StreamFrame): string {
  return `data: ${JSON.stringify(event)}\n\n`
}

function rawBody(chunks: string[]) {
  const encoder = new TextEncoder()
  return {
    getReader() {
      let i = 0
      return {
        async read() {
          if (i >= chunks.length) return { done: true, value: undefined }
          return { done: false, value: encoder.encode(chunks[i++]) }
        },
        releaseLock() {},
        cancel: async () => {},
      }
    },
  }
}

const EARLIER: Message[] = [
  { id: 'user-0', role: 'USER', content: 'Good morning.', createdAt: '2026-01-01T00:00:00Z' },
  { id: 'assistant-0', role: 'ASSISTANT', content: 'And to you.', createdAt: '2026-01-01T00:00:01Z' },
]

interface SetupOptions {
  chunks: string[]
  /** Whether the server saved the user's line (the read then carries its row). */
  savedRow?: boolean
  /**
   * When the read lands: inside the post-failure `fetchChat()`, or later (a
   * realtime hint's read after the turn is over).
   */
  readArrives?: 'during-fetch' | 'later'
  /** A Staff row the turn wrote after the user's line (a Commonplace whisper). */
  staffRowAfter?: boolean
  composerText?: string
}

/** A Staff row: an ASSISTANT-role whisper with words in it, not a reply. */
const STAFF_ROW: Message = {
  id: 'staff-1',
  role: 'ASSISTANT',
  content: 'The Commonplace Book recalls a ferry timetable.',
  createdAt: '2026-01-01T00:00:03Z',
  systemSender: 'commonplaceBook',
  systemKind: 'consolidated',
}

function setup({ chunks, savedRow = true, readArrives = 'during-fetch', staffRowAfter = false, composerText = '' }: SetupOptions) {
  let messages: Message[] = [...EARLIER]
  const setMessages = jest.fn((next: Message[] | ((prev: Message[]) => Message[])) => {
    messages = typeof next === 'function' ? next(messages) : next
  })

  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => ({ ok: true, body: rawBody(chunks) })) as never

  // The authoritative read: the temp bubble becomes the saved row, with any
  // Staff row the turn wrote after it (or, for a send that never landed, the
  // bubble stays as it was).
  const deliverRead = () => {
    if (!savedRow) return
    messages = messages.map((m) => (m.id.startsWith('temp-user-') ? { ...m, id: 'user-1' } : m))
    if (staffRowAfter) messages = [...messages, STAFF_ROW]
  }
  const fetchChat = jest.fn(async () => {
    if (readArrives === 'during-fetch') deliverRead()
  })

  const inputRef = {
    current: {
      focus: jest.fn(),
      scrollIntoView: jest.fn(),
      getMarkdown: () => composerText,
      setMarkdown: jest.fn(),
      prependText: jest.fn(),
      getEditor: () => null,
    },
  }

  const rendered = renderHook(
    ({ chatId }: { chatId: string }) =>
      useSSEStreaming({
        chatId,
        setMessages: setMessages as never,
        isMultiChar: false,
        hasActiveCharacters: true,
        participantsAsBase: [],
        isPaused: false,
        setRespondingParticipantId: jest.fn(),
        activeTypingParticipantId: null,
        impersonatingParticipantIds: [],
        fetchChat,
        clearProvisionalMessages: jest.fn(),
        scrollOnUserMessage: jest.fn(),
        scrollOnStreamComplete: jest.fn(),
        setAttachedFiles: jest.fn(),
        inputRef: inputRef as never,
        getFirstCharacterParticipant: () => ({ id: 'participant-1' }) as never,
        setPauseState: jest.fn(),
      } as never),
    { initialProps: { chatId: 'chat-1' } },
  )

  const send = async () => {
    await act(async () => {
      await rendered.result.current.sendMessage(null, TEXT, jest.fn(), [], [], jest.fn(), jest.fn(), jest.fn())
    })
  }

  return { rendered, send, deliverRead, messages: () => messages, setChunks: (next: string[]) => {
    ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => ({ ok: true, body: rawBody(next) })) as never
  } }
}

const SAVED_THEN_FAILED = frame({
  kind: 'error',
  message: 'Failed to generate response',
  errorType: 'Error',
  details: 'The provider refused the key',
  userMessagePersisted: true,
  pendingToolResultsPersisted: true,
})

const NEVER_SAVED = frame({
  kind: 'error',
  message: 'Failed to generate response',
  errorType: 'Error',
  details: 'No API key configured for this connection profile',
  userMessagePersisted: false,
  pendingToolResultsPersisted: false,
})

describe('useSSEStreaming — the inline turn error', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('keeps the reason of a send whose line was saved', async () => {
    const h = setup({ chunks: [SAVED_THEN_FAILED] })

    await h.send()

    expect(showErrorToast).toHaveBeenCalledTimes(1)
    expect(h.rendered.result.current.turnError).toEqual({
      message: 'Failed to generate response: The provider refused the key',
    })
  })

  it('shows beside Resend when the saved row arrives after the read and a Staff row follows it', async () => {
    // The live ordering: the turn wrote a Commonplace whisper after the user's
    // line, and the row reached the transcript on a later read.
    const h = setup({ chunks: [SAVED_THEN_FAILED], readArrives: 'later', staffRowAfter: true })

    await h.send()
    act(() => h.deliverRead())

    // The failure is kept with the chat, not tied to whatever the transcript
    // held at one instant...
    expect(h.rendered.result.current.turnError).toEqual({
      message: 'Failed to generate response: The provider refused the key',
    })
    // ...and the saved line still offers Resend: a Staff row is not a reply.
    expect(canResendMessage(h.messages(), 'user-1')).toBe(true)
  })

  it('shows beside Resend when the read lands in time but a Staff row follows the line', async () => {
    const h = setup({ chunks: [SAVED_THEN_FAILED], staffRowAfter: true })

    await h.send()

    expect(h.rendered.result.current.turnError).not.toBeNull()
    expect(canResendMessage(h.messages(), 'user-1')).toBe(true)
  })

  it('keeps the reason the server gave for an empty reply', async () => {
    const h = setup({
      chunks: [frame(doneFrame({ outcome: 'empty', emptyResponseReason: 'The model said nothing at all.' }))],
    })

    await h.send()

    expect(showErrorToast).toHaveBeenCalledWith('The model said nothing at all.')
    expect(h.rendered.result.current.turnError).toEqual({
      message: 'The model said nothing at all.',
    })
  })

  it('gives a send handed back to the composer the toast only', async () => {
    const h = setup({ chunks: [NEVER_SAVED], savedRow: false })

    await h.send()

    expect(showErrorToast).toHaveBeenCalledTimes(1)
    expect(h.rendered.result.current.turnError).toBeNull()
  })

  it('keeps nothing for a send that did not land, even when nothing was handed back', async () => {
    // The composer already holds new words, so nothing is restored, and the
    // server says the line was never saved: no row will offer Resend for it.
    const h = setup({ chunks: [NEVER_SAVED], savedRow: false, composerText: 'Something new.' })

    await h.send()

    expect(h.rendered.result.current.turnError).toBeNull()
  })

  it('clears on the next send', async () => {
    const h = setup({ chunks: [SAVED_THEN_FAILED] })
    await h.send()
    expect(h.rendered.result.current.turnError).not.toBeNull()

    h.setChunks([frame(doneFrame({ messageId: 'assistant-9', participantId: 'participant-1' }))])
    await h.send()

    expect(h.rendered.result.current.turnError).toBeNull()
  })

  it('clears when the chat changes', async () => {
    const h = setup({ chunks: [SAVED_THEN_FAILED] })
    await h.send()
    expect(h.rendered.result.current.turnError).not.toBeNull()

    h.rendered.rerender({ chatId: 'chat-2' })
    expect(h.rendered.result.current.turnError).toBeNull()

    // Coming back does not bring it back: it was dropped, not hidden.
    h.rendered.rerender({ chatId: 'chat-1' })
    expect(h.rendered.result.current.turnError).toBeNull()
  })

  it('clears on clearTurnError (the Salon calls it on Resend)', async () => {
    const h = setup({ chunks: [SAVED_THEN_FAILED] })
    await h.send()
    expect(h.rendered.result.current.turnError).not.toBeNull()

    act(() => h.rendered.result.current.clearTurnError())
    expect(h.rendered.result.current.turnError).toBeNull()
  })
})
