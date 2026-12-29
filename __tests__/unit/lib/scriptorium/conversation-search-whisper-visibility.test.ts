/**
 * A character's conversation search returns each hit as its own seat heard
 * the chat (#692).
 *
 * The stored chunks are the operator's view, whispers included. Real search,
 * real render-chat and real Markdown renderer; only the repositories, speaker
 * names, the cosine score and the logger are stubbed. A whisper the searcher
 * was no party to — the operator's aside to another seat, that seat's
 * targeted reply, the Commonplace Book's note to it — must not reach the
 * searcher in any snippet; a chunk with nothing left to show is passed over
 * and the next candidate takes its slot; the operator-wide search is unchanged.
 */
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

jest.mock('@/lib/chat/speaker-names', () => ({
  ...(jest.requireActual('@/lib/chat/speaker-names') as object),
  loadSpeakerNames: async () => new Map([['p-ada', 'Ada'], ['p-basil', 'Basil'], ['p-op', 'Operator']]),
}))
// The score of a chunk is the first component of its stored embedding.
jest.mock('@/lib/embedding/embedding-service', () => ({
  cosineSimilarity: (_q: Float32Array, e: Float32Array) => e[0],
}))
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() }),
}))

const { searchConversationChunks: search } = require('@/lib/scriptorium/conversation-search') as typeof import('@/lib/scriptorium/conversation-search')
const { heardBySeat } = require('@/lib/chat/context/seat-reach') as typeof import('@/lib/chat/context/seat-reach')

type Options = Parameters<typeof search>[1]
/** The search as the search tool calls it: with the one visibility rule. */
const searchConversationChunks = (q: Float32Array, options: Options) => search(q, { seatHears: heardBySeat, ...options })

const t = (n: number) => `2026-12-01T10:0${n}:00.000Z`
const events = [
  { id: 'm1', type: 'message', role: 'USER', content: 'Good evening, both.', participantId: 'p-op', createdAt: t(1) },
  { id: 'm2', type: 'message', role: 'ASSISTANT', content: 'Ada says hello.', participantId: 'p-ada', createdAt: t(2) },
  { id: 'm3', type: 'message', role: 'ASSISTANT', content: 'SECRET-COMMONPLACE-FOR-BASIL', participantId: null, systemSender: 'commonplaceBook', targetParticipantIds: ['p-basil'], createdAt: t(3) },
  { id: 'm4', type: 'message', role: 'USER', content: 'SECRET-OP-TO-BASIL', participantId: 'p-op', targetParticipantIds: ['p-basil'], createdAt: t(4) },
  { id: 'm5', type: 'message', role: 'ASSISTANT', content: 'SECRET-BASIL-REPLY', participantId: 'p-basil', targetParticipantIds: ['p-op'], createdAt: t(5) },
  { id: 'm6', type: 'message', role: 'USER', content: 'And the weather?', participantId: 'p-op', createdAt: t(6) },
  { id: 'm7', type: 'message', role: 'ASSISTANT', content: 'Ada mentions rain.', participantId: 'p-ada', createdAt: t(7) },
]
const SECRETS = ['SECRET-OP-TO-BASIL', 'SECRET-BASIL-REPLY', 'SECRET-COMMONPLACE-FOR-BASIL']

const chat = {
  id: 'chat-1', title: 'Parlour', createdAt: t(0), updatedAt: t(7),
  participants: [
    { id: 'p-ada', characterId: 'char-ada', type: 'CHARACTER' },
    { id: 'p-basil', characterId: 'char-basil', type: 'CHARACTER' },
    { id: 'p-op', type: 'PERSONA' },
  ],
}

/** Stored chunks: the operator's view, as the render job writes them. */
function chunk(index: number, score: number, messageIds: string[], content: string) {
  return {
    id: `chunk-${index}`, chatId: 'chat-1', interchangeIndex: index,
    content, participantNames: [], messageIds,
    embedding: new Float32Array([score]),
  }
}
const chunks = [
  // Interchange 0: public lines plus a Commonplace note to Basil.
  chunk(0, 0.6, ['m1', 'm2', 'm3'], '## Interchange 0\n\nGood evening, both.\n\nAda says hello.\n\nSECRET-COMMONPLACE-FOR-BASIL\n'),
  // Interchange 1: the operator's aside to Basil and Basil's whispered reply.
  chunk(1, 0.9, ['m4', 'm5'], '## Interchange 1\n\nSECRET-OP-TO-BASIL\n\nSECRET-BASIL-REPLY\n'),
  // Interchange 2: public.
  chunk(2, 0.5, ['m6', 'm7'], '## Interchange 2\n\nAnd the weather?\n\nAda mentions rain.\n'),
]

const query = new Float32Array([1])

describe('conversation search whisper visibility', () => {
  let repos: FakeRepositories
  let stored: typeof chunks

  beforeEach(() => {
    stored = chunks
    repos = useFakeRepositories({
      chats: {
        findByCharacterId: async () => [chat] as never,
        findAll: async () => [chat] as never,
        getMessages: async () => events as never,
        // As the message index answers: it holds what was said, whispers too, and no staff line.
        findMessageIdsByPhrase: async (_chatIds, phrase) =>
          events.filter(e => !e.systemSender && e.content.toLowerCase().includes(phrase)).map(e => e.id),
      },
      conversationChunks: {
        readVectorsForChats: async function* () { yield stored },
        findByIds: async (ids) => stored.filter(c => ids.includes(c.id)) as never,
        findIdsMadeFromMessages: async (_chatIds, ids) =>
          new Set(stored.filter(c => c.messageIds.some(id => ids.includes(id))).map(c => c.id)),
      },
    })
  })

  it('never shows a character a whisper its seat did not hear, and still fills the limit', async () => {
    const results = await searchConversationChunks(query, { characterId: 'char-ada', limit: 2 })

    expect(results.map(r => r.interchangeIndex)).toEqual([0, 2])
    for (const r of results) {
      for (const secret of SECRETS) expect(r.content).not.toContain(secret)
    }
    // The rebuilt chunk keeps its heading, its heard lines and the whole chat's numbers.
    expect(results[0].content).toMatch(/^## Interchange 0\n/)
    expect(results[0].content).toContain('### Message 0 (Operator)')
    expect(results[0].content).toContain('Good evening, both.')
    expect(results[0].content).toContain('### Message 1 (Ada)')
    expect(results[0].content).toContain('Ada says hello.')
    expect(results[0].content).not.toContain('# Conversation:')
    // An untouched chunk comes back as stored.
    expect(results[1].content).toBe(chunks[2].content)
    // Messages are loaded once for the hit chat, plus once for the one rebuild.
    expect(repos.mocks.chats.getMessages).toHaveBeenCalledTimes(2)
  })

  it('gives a phrase found only in a whisper no literal boost', async () => {
    // Interchange 0's stored text holds the phrase only inside the Commonplace note.
    const results = await searchConversationChunks(query, {
      characterId: 'char-ada',
      limit: 3,
      query: 'SECRET-COMMONPLACE-FOR-BASIL',
      applyLiteralPhraseBoost: true,
    })
    const first = results.find(r => r.interchangeIndex === 0)!
    expect(first.score).toBeCloseTo(0.6)
    for (const secret of SECRETS) expect(first.content).not.toContain(secret)
  })

  it('gives a phrase of a whisper no boost either when the index finds it', async () => {
    const results = await searchConversationChunks(query, {
      characterId: 'char-ada', limit: 3, query: 'SECRET-BASIL-REPLY', applyLiteralPhraseBoost: true,
    })
    expect(results.map(r => [r.interchangeIndex, r.score])).toEqual([[0, expect.closeTo(0.6)], [2, expect.closeTo(0.5)]])
    const heard = await searchConversationChunks(query, {
      characterId: 'char-basil', limit: 1, query: 'SECRET-BASIL-REPLY', applyLiteralPhraseBoost: true,
    })
    expect(heard[0]).toMatchObject({ interchangeIndex: 1, score: expect.closeTo(0.95) })
  })

  it('fails when the transcript cannot be read, and never shows the chunk as stored', async () => {
    repos.failReads('chats', 'getMessages')
    await expect(searchConversationChunks(query, { characterId: 'char-ada', limit: 3 }))
      .rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('shows the whispered lines to the seat that heard them', async () => {
    const results = await searchConversationChunks(query, { characterId: 'char-basil', limit: 3 })
    expect(results.map(r => r.interchangeIndex)).toEqual([1, 0, 2])
    expect(results[0].content).toBe(chunks[1].content)
    expect(results[1].content).toBe(chunks[0].content)
  })

  it('passes over a chunk that names no messages when the seat missed something', async () => {
    stored = [
      chunk(5, 0.95, [], '## Interchange 5\n\nSECRET-OP-TO-BASIL\n'),
      chunks[2],
    ]
    const results = await searchConversationChunks(query, { characterId: 'char-ada', limit: 2 })
    expect(results.map(r => r.interchangeIndex)).toEqual([2])
  })

  it('keeps from a late joiner without the history what was said before it came', async () => {
    const lateChat = {
      ...chat,
      participants: [
        { ...chat.participants[0], createdAt: t(0), hasHistoryAccess: false },
        { ...chat.participants[1], createdAt: t(7), hasHistoryAccess: false },
        { ...chat.participants[2], createdAt: t(0), hasHistoryAccess: false },
      ],
    }
    repos.mocks.chats.findByCharacterId.mockResolvedValue([lateChat] as never)
    const late = await searchConversationChunks(query, { characterId: 'char-basil', limit: 3 })
    expect(late.map(r => r.interchangeIndex)).toEqual([2])
    expect(late[0].content).toContain('Ada mentions rain.')
    expect(late[0].content).not.toContain('And the weather?')
    // A seat that was there from the start still finds all it heard.
    const first = await searchConversationChunks(query, { characterId: 'char-ada', limit: 3 })
    expect(first.map(r => r.interchangeIndex)).toEqual([0, 2])
    expect(first[1].content).toBe(chunks[2].content)
  })

  it('without a rule, a character hears only the room', async () => {
    const results = await search(query, { characterId: 'char-basil', limit: 3 })
    for (const r of results) {
      for (const secret of SECRETS) expect(r.content).not.toContain(secret)
    }
    expect(results.map(r => r.interchangeIndex)).toEqual([0, 2])
  })

  it('leaves the operator-wide search as stored', async () => {
    const results = await searchConversationChunks(query, { userId: 'u', limit: 3 })
    expect(results.map(r => r.interchangeIndex)).toEqual([1, 0, 2])
    expect(results[0].content).toContain('SECRET-OP-TO-BASIL')
    expect(repos.mocks.chats.getMessages).not.toHaveBeenCalled()
  })
})
