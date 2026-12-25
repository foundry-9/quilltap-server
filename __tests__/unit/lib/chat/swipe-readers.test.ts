/**
 * The newest version of a regenerated reply is the one that counts. The prompt,
 * the summary fold and the Scriptorium render all read a chat through
 * `withoutSupersededSwipes`, so a version a regenerate replaced reaches no
 * model and no transcript.
 */

import { createMockCharacter, createMockChat } from '@/__tests__/unit/lib/fixtures/test-factories'
import { partitionMessagesIntoTurns, turnsFolded } from '@/lib/chat/context-summary'
import { createTurnTranscript } from '@/lib/chat/context/turn-transcript'
import { getRepositories } from '@/lib/repositories/factory'
import { renderConversationMarkdown } from '@/lib/scriptorium/markdown-renderer'
import { buildMessageContext } from '@/lib/services/chat-message/context-builder.service'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))
jest.mock('@/lib/memory/recall/search', () => ({
  searchRecall: jest.fn(async () => ({ candidates: [], ranked: [], strategy: 'text', trace: [] })),
}))
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn().mockRejectedValue(new Error('none')),
}))
jest.mock('@/lib/post-office/mailbox', () => ({
  ...jest.requireActual('@/lib/post-office/mailbox'),
  collectUnalertedMail: jest.fn(async () => []),
}))

const at = (second: number) => `2026-01-01T10:00:0${second}.000Z`
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const seat = (n: number, characterId: string, controlledBy = 'llm') => ({
  id: id(n), type: 'CHARACTER', characterId, controlledBy, status: 'active', isActive: true, displayOrder: n,
  hasHistoryAccess: true, createdAt: at(0), updatedAt: at(0),
})
const row = (n: number, role: string, content: string, participantId: string, second: number, swipeIndex?: number) => ({
  type: 'message', id: id(n), role, content, participantId, createdAt: at(second), attachments: [],
  ...(swipeIndex === undefined ? {} : { swipeGroupId: 'group', swipeIndex }),
})

/** A question, its answer regenerated once, and a word after it. */
const ROWS = [
  row(1, 'USER', 'Where is the key?', id(9), 1),
  row(2, 'ASSISTANT', 'REJECTED: in the well', id(7), 2, 0),
  row(3, 'ASSISTANT', 'KEPT: under the mat', id(7), 2, 1),
  row(4, 'USER', 'So it is.', id(9), 3),
]

/** A repository whose lists are empty and whose single reads find nothing. */
const emptyRepo = () => new Proxy({}, {
  get: (_target, name) => {
    if (name === 'then') return undefined
    const lists = /^(findBy.*(s|Id)|findAll|findPending|findConsumed|findHot|list|search)/.test(String(name))
    return jest.fn(async () => (lists && !/^findById(Raw)?$/.test(String(name)) ? [] : null))
  },
})

function reposWith(characters: Map<string, unknown>) {
  const special: Record<string, unknown> = {
    characters: {
      findById: async (c: string) => characters.get(c) ?? null,
      findByIdRaw: async (c: string) => characters.get(c) ?? null,
      findByIds: async () => [...characters.values()],
      findAll: async () => [...characters.values()],
    },
    chats: { getMessages: async () => ROWS, findById: async () => null, update: async () => null, addMessage: async () => null },
  }
  const repos = new Proxy(special, { get: (target, name) => target[name as string] ?? (target[name as string] = emptyRepo()) })
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  return repos
}

it.each([['one character', false], ['several characters', true]])('the prompt, with %s: only the newest version is sent', async (_name, multi) => {
  const mara = createMockCharacter({ id: 'char-a', name: 'Mara' })
  const all = new Map<string, unknown>([
    ['char-a', mara],
    ['char-b', createMockCharacter({ id: 'char-b', name: 'Olin' })],
    ['char-u', createMockCharacter({ id: 'char-u', name: 'Pell' })],
  ])
  const participants = [seat(7, 'char-a'), ...(multi ? [seat(8, 'char-b')] : []), seat(9, 'char-u', 'user')]
  const repos = reposWith(all)
  const { formattedMessages } = await buildMessageContext({
    repos, userId: 'u', character: mara, characterParticipant: participants[0],
    chat: createMockChat({ id: id(5), participants: participants as never, contextSummary: null, messageCount: 4 }),
    connectionProfile: { id: 'p', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {} },
    userCharacter: { name: 'Pell', description: '' }, isMultiCharacter: multi, participantCharacters: all,
    roleplayTemplate: null, chatSettings: null, newUserMessage: 'Thank you.', isContinueMode: false,
  } as never, ROWS as never, [])
  const sent = formattedMessages.map((m) => m.content).join('\n')
  expect(sent).toContain('KEPT: under the mat')
  expect(sent).not.toContain('REJECTED')
})

it('the turn’s other readers of the chat see only the newest version', async () => {
  reposWith(new Map())
  const events = await createTurnTranscript('chat-1').events()
  expect(events.map((e) => e.id)).toEqual([id(1), id(3), id(4)])
})

describe('the summary fold', () => {
  it('folds only the newest version', () => {
    const turns = partitionMessagesIntoTurns(ROWS as never)
    expect(turns.map((t) => t.ids)).toEqual([[id(1), id(3)], [id(4)]])
  })

  it('counts a regenerated line of an autonomous room as one turn', () => {
    const lines = ROWS.filter((r) => r.role === 'ASSISTANT')
    expect(partitionMessagesIntoTurns(lines as never, 'autonomous')).toHaveLength(1)
  })

  it('places its cursor by the messages the summary covers, when an older count gave each version a turn', () => {
    const line = (n: number, swipe?: number) => row(n, 'ASSISTANT', `line ${n}`, id(9), n, swipe)
    // Lines 1, 2 (regenerated as 3) and 4 were folded as four turns; 5 was not.
    const turns = partitionMessagesIntoTurns([line(1), line(2, 0), line(3, 1), line(4), line(5)] as never, 'autonomous')
    expect(turnsFolded(turns, { lastSummaryTurn: 4, summaryAnchorMessageIds: [id(1), id(2), id(3), id(4)] })).toBe(3)
    expect(turnsFolded(turns, { lastSummaryTurn: 2, summaryAnchorMessageIds: [] })).toBe(2)
    expect(turnsFolded(turns, { lastSummaryTurn: 0, summaryAnchorMessageIds: [] })).toBe(0)
  })
})

it('the Scriptorium renders only the newest version, and moves no other message’s number', () => {
  const { markdown, interchanges } = renderConversationMarkdown(ROWS as never, [], new Map())
  expect(markdown).toContain('KEPT: under the mat')
  expect(markdown).not.toContain('REJECTED')
  // Annotations are kept by message number, so the number a line had it keeps.
  expect([...markdown.matchAll(/^### Message (\d+)/gm)].map((m) => Number(m[1]))).toEqual([0, 2, 3])
  expect(interchanges.flatMap((i) => i.messageIds)).toEqual([id(1), id(3), id(4)])
})
