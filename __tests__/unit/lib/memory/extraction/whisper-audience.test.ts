/**
 * A whisper reaches only the memories of those who heard it.
 *
 * Amy whispers to Bea; Cleo is in the room. Cleo's OTHER memories (per turn
 * and per fold) and the shared episode never read the whisper. Amy, who said
 * it, and Bea, who heard it, still do.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(() => ({})) }))
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({ executeCheapLLMTask: jest.fn() }))
jest.mock('@/lib/memory/admission', () => require('../../../../helpers/admission-mock').admissionModuleMock())
jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...l, child: jest.fn(() => l) } }
})

import { getRepositories } from '@/lib/repositories/factory'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { runFoldPass } from '@/lib/memory/extraction'
import {
  buildTurnTranscript,
  transcriptVisibleTo,
  withPriorAsMaterial,
} from '@/lib/services/chat-message/turn-transcript'
import type { Character, MessageEvent } from '@/lib/schemas/types'
import { admissionOutcome, mockAdmitRow } from '../../../../helpers/admission-mock'
import {
  makeExtractionContext,
  participantsFor,
  seatMessage,
  type TestSeat,
} from '../../../../helpers/extraction-context'

const mockExecute = jest.mocked(executeCheapLLMTask)

const AMY: TestSeat = { characterId: 'c-amy', name: 'Amy', participantId: 's-amy' }
const BEA: TestSeat = { characterId: 'c-bea', name: 'Bea', participantId: 's-bea' }
const CLEO: TestSeat = { characterId: 'c-cleo', name: 'Cleo', participantId: 's-cleo' }
const USER: TestSeat = { characterId: 'c-user', name: 'Ula', participantId: 's-user', isUser: true }

const AT = '2026-10-01T10:00:00.000Z'
const said = (id: string, seat: TestSeat, text: string, over: Partial<MessageEvent> = {}) =>
  seatMessage(id, seat, text, AT, over)

const WHISPER = 'SECRET-the-key-is-under-the-mat'

const characters = new Map<string, Character>(
  [AMY, BEA, CLEO, USER].map(s => [s.characterId, { id: s.characterId, name: s.name, pronouns: null } as unknown as Character]),
)

describe('transcriptVisibleTo', () => {
  const messages = [
    said('o1', USER, 'Good evening, all.'),
    said('m1', AMY, 'Lovely night.'),
    said('m2', AMY, WHISPER, { targetParticipantIds: ['s-bea'] }),
    said('m3', BEA, 'Indeed.'),
    said('m4', CLEO, 'Quite.'),
  ]
  const transcript = buildTurnTranscript(messages, participantsFor([USER, AMY, BEA, CLEO]), characters, {
    turnOpenerMessageId: 'o1',
  })
  const text = (t: ReturnType<typeof transcriptVisibleTo>) =>
    [t.userMessage ?? '', ...t.characterSlices.map(s => s.text), ...(t.priorSlices ?? []).map(s => s.text)].join('\n')

  it('leaves the whisper out for a seat that neither sent nor received it', () => {
    const heard = transcriptVisibleTo(transcript, 's-cleo')
    expect(text(heard)).not.toContain(WHISPER)
    const amy = heard.characterSlices.find(s => s.characterId === 'c-amy')!
    expect(amy.text).toBe('Lovely night.')
    expect(amy.contributingMessageIds).toEqual(['m1'])
  })

  it('keeps the whisper for the sender and the recipient', () => {
    expect(text(transcriptVisibleTo(transcript, 's-amy'))).toContain(WHISPER)
    expect(text(transcriptVisibleTo(transcript, 's-bea'))).toContain(WHISPER)
  })

  it('hears only the room for a holder with no seat', () => {
    expect(text(transcriptVisibleTo(transcript, null))).not.toContain(WHISPER)
  })

  it('returns a transcript with no whispers unchanged', () => {
    const plain = buildTurnTranscript(messages.filter(m => m.id !== 'm2'), participantsFor([USER, AMY, BEA, CLEO]), characters, {
      turnOpenerMessageId: 'o1',
    })
    expect(transcriptVisibleTo(plain, 's-cleo')).toBe(plain)
  })

  it('drops a slice made only of whispers, and a whispered opener', () => {
    const whispered = [
      said('o1', USER, WHISPER, { targetParticipantIds: ['s-amy'] }),
      said('m1', BEA, WHISPER, { targetParticipantIds: ['s-amy'] }),
      said('m2', CLEO, 'Quite.'),
    ]
    const t = buildTurnTranscript(whispered, participantsFor([USER, AMY, BEA, CLEO]), characters, { turnOpenerMessageId: 'o1' })
    const heard = transcriptVisibleTo(t, 's-cleo')
    expect(heard.userMessage).toBeNull()
    expect(heard.characterSlices.map(s => s.characterId)).toEqual(['c-cleo'])
    expect(text(transcriptVisibleTo(t, 's-amy'))).toContain(WHISPER)
  })

  it('carries the audience through withPriorAsMaterial', () => {
    const t = buildTurnTranscript(messages, participantsFor([USER, AMY, BEA, CLEO]), characters, {
      turnOpenerMessageId: 'o1',
      extractAfterMessageId: 'm2',
    })
    expect(t.priorSlices?.length).toBeGreaterThan(0)
    expect(text(transcriptVisibleTo(withPriorAsMaterial(t), 's-cleo'))).not.toContain(WHISPER)
    expect(text(transcriptVisibleTo(t, 's-cleo'))).not.toContain(WHISPER)
  })
})

describe('fold passes and whispers', () => {
  const stretch = [
    said('m1', AMY, 'Lovely night.'),
    said('m2', AMY, WHISPER, { targetParticipantIds: ['s-bea'] }),
    said('m3', BEA, 'Indeed.'),
    said('m4', CLEO, 'Quite.'),
  ]

  /** Each call's prompt text, in call order. */
  const prompts = () => mockExecute.mock.calls.map(c => (c[1] as Array<{ content: string }>).map(m => m.content).join('\n'))

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getRepositories).mockReturnValue({
      memories: { findByCharacterAndSourceMessageIds: jest.fn(async () => []), addRelatedMemoryIds: jest.fn(async () => []) },
    } as never)
    mockAdmitRow.mockResolvedValue(admissionOutcome('insert', { id: 'mem-1', relatedMemoryIds: [] }))
    mockExecute.mockImplementation(async (_sel, _messages, _user, parse) =>
      ({ success: true, result: (parse as (raw: string) => unknown)('[]') }) as never)
  })

  it("keeps a whisper between Amy and Bea out of Cleo's fold OTHER call", async () => {
    const ctx = makeExtractionContext({
      seats: [AMY, BEA, CLEO],
      messages: stretch,
      mode: { otherPass: 'fold', foldCandidatesPerSubject: 3 },
    })
    await runFoldPass(ctx, 'other-fold', { windowMessages: stretch })

    expect(mockExecute).toHaveBeenCalledTimes(3)
    const [amy, bea, cleo] = prompts()
    // One call per observer, in order of first line: Amy, Bea, Cleo.
    expect(amy).toContain(WHISPER)
    expect(bea).toContain(WHISPER)
    expect(cleo).not.toContain(WHISPER)
    expect(cleo).toContain('Quite.')
  })

  it('keeps every whisper out of the shared episode call', async () => {
    const ctx = makeExtractionContext({ seats: [AMY, BEA, CLEO], messages: stretch })
    await runFoldPass(ctx, 'episode-fold', { windowMessages: stretch })

    expect(mockExecute).toHaveBeenCalledTimes(1)
    const prompt = prompts()[0]
    expect(prompt).not.toContain(WHISPER)
    expect(prompt).toContain('Lovely night.')
  })

  it('makes no episode call when the whole stretch was whispered', async () => {
    const whispers = stretch.map(m => ({ ...m, targetParticipantIds: ['s-bea'] })) as MessageEvent[]
    const ctx = makeExtractionContext({ seats: [AMY, BEA, CLEO], messages: whispers })
    await runFoldPass(ctx, 'episode-fold', { windowMessages: whispers })

    expect(mockExecute).not.toHaveBeenCalled()
  })
})
