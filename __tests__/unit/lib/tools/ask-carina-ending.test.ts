/**
 * A Carina answer whose provider never said why it stopped (#1107): the model
 * that asked is told beside the answer, and the `posted` frame says so.
 */

jest.mock('@/lib/services/carina/carina.service', () => ({ runCarinaQuery: jest.fn() }))
jest.mock('@/lib/services/prospero-notifications/writer', () => ({ postProsperoCarinaError: jest.fn() }))

import { parseFrame } from '@/lib/chat/stream-frames'
import { executeToolCallWithContext } from '@/lib/chat/tool-executor'
import type { MessageEvent } from '@/lib/schemas/types'
import { runCarinaQuery } from '@/lib/services/carina/carina.service'
import { postProsperoCarinaError } from '@/lib/services/prospero-notifications/writer'
import { encodeCarinaAnswerEvent } from '@/lib/services/chat-message/streaming.service'
import { offeredTools } from '@/lib/tools/effects'
import { ANSWER_MAY_BE_INCOMPLETE_NOTE, formatAskCarinaResults } from '@/lib/tools/handlers/ask-carina-handler'

const MESSAGE = { id: 'm-1', type: 'message', role: 'ASSISTANT', content: 'Paris, wh', createdAt: '2026-11-02T09:00:00.000Z', attachments: [] } as unknown as MessageEvent

describe('ask_carina', () => {
  it.each([[true, { answer: 'Paris, wh', note: ANSWER_MAY_BE_INCOMPLETE_NOTE }], [undefined, { answer: 'Paris, wh' }]])(
    'tells the caller about the ending: %s',
    async (endedWithoutReason, expected) => {
      jest.mocked(runCarinaQuery).mockResolvedValue({
        ok: true, answer: 'Paris, wh', messageId: 'm-1', message: MESSAGE, answererId: 'c-1', answererName: 'Sage', endedWithoutReason,
      } as never)
      const out = await executeToolCallWithContext(
        { name: 'ask_carina', arguments: { character: 'Sage', question: 'What is the capital of France?' } },
        { chatId: 'chat-1', userId: 'u1', characterId: 'c-2', toolOffer: offeredTools(['ask_carina']) } as never,
      )
      expect(out).toMatchObject({ toolName: 'ask_carina', success: true })
      expect(out.result).toEqual(expected)
    },
  )

  it.each([['stopped', 0], ['llm-failed', 1]])('has Prospero report a failure but not a Stop: %s (L239)', async (kind, reports) => {
    jest.mocked(postProsperoCarinaError).mockClear()
    jest.mocked(runCarinaQuery).mockResolvedValue({ ok: false, error: { kind, characterName: 'Brahma' } } as never)
    const out = await executeToolCallWithContext(
      { name: 'ask_carina', arguments: { character: 'Brahma', question: 'How many chats are there?' } },
      { chatId: 'chat-1', userId: 'u1', characterId: 'c-2', toolOffer: offeredTools(['ask_carina']) } as never,
    )
    expect(out.success).toBe(false)
    expect(postProsperoCarinaError).toHaveBeenCalledTimes(reports)
    if (kind === 'stopped') expect(out.error).toBe('The operator stopped the turn before an answer came. Nothing was posted.')
  })

  it('writes the note after the answer in the text form', () => {
    expect(formatAskCarinaResults({ success: true, answer: 'Paris, wh', note: 'Cut.' })).toBe('Paris, wh\n\n[Cut.]')
    expect(formatAskCarinaResults({ success: true, answer: 'Paris.' })).toBe('Paris.')
  })
})

describe('the posted frame of a Carina answer', () => {
  it.each([[true, true], [false, undefined]])('says whether the answer may be missing its ending: %s', (ended, marked) => {
    const text = new TextDecoder().decode(encodeCarinaAnswerEvent(new TextEncoder(), MESSAGE, ended))
    const frame = parseFrame(text.replace(/^data: /, ''))
    expect(frame).toMatchObject({ kind: 'posted', what: 'carinaAnswer', message: { id: 'm-1' } })
    expect((frame as { endedWithoutReason?: boolean }).endedWithoutReason).toBe(marked)
  })
})
