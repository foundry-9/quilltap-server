/**
 * A character removed from a chat and added again without the history reads the
 * chat from its return on, like a newcomer; with the history it reads all of it.
 * The prompt is the one `buildMessageContext` really builds.
 */

import { createMockCharacter, createMockChat } from '@/__tests__/unit/lib/fixtures/test-factories'
import { getRepositories } from '@/lib/repositories/factory'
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

const at = (second: number) => `2026-01-01T10:00:${String(second).padStart(2, '0')}.000Z`
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const seat = (n: number, characterId: string, controlledBy: string, hasHistoryAccess: boolean) => ({
  id: id(n), type: 'CHARACTER', characterId, controlledBy, status: 'active', isActive: true, displayOrder: n,
  hasHistoryAccess, createdAt: at(0), updatedAt: at(0),
})
const row = (n: number, role: string, content: string, participantId: string | null, extra: object = {}) =>
  ({ type: 'message', id: id(n), role, content, participantId, createdAt: at(n), attachments: [], ...extra })
const host = (n: number, content: string, toStatus: string) =>
  row(n, 'ASSISTANT', content, null, { systemSender: 'host', systemKind: toStatus === 'removed' ? 'remove' : 'add', hostEvent: { participantId: id(70), toStatus } })

const ROWS = [
  host(1, 'WELCOME', 'active'),
  row(2, 'USER', 'FIRST STAY: the key is under the mat', id(90)),
  row(3, 'ASSISTANT', 'OWN OLD LINE', id(70)),
  host(4, 'FAREWELL', 'removed'),
  row(5, 'USER', 'WHILE AWAY: it is in the well now', id(90)),
  host(6, 'WELCOME BACK', 'active'),
  row(7, 'USER', 'SINCE: good evening again', id(90)),
]

/** A repository whose lists are empty and whose single reads find nothing. */
const emptyRepo = () => new Proxy({}, {
  get: (_target, name) => {
    if (name === 'then') return undefined
    const lists = /^(findBy.*(s|Id)|findAll|findPending|findConsumed|findHot|list|search)/.test(String(name))
    return jest.fn(async () => (lists && !/^findById(Raw)?$/.test(String(name)) ? [] : null))
  },
})

async function promptFor(hasHistoryAccess: boolean): Promise<string> {
  const mara = createMockCharacter({ id: 'char-a', name: 'Mara' })
  const all = new Map<string, unknown>([
    ['char-a', mara],
    ['char-b', createMockCharacter({ id: 'char-b', name: 'Olin' })],
    ['char-u', createMockCharacter({ id: 'char-u', name: 'Pell' })],
  ])
  const special: Record<string, unknown> = {
    characters: {
      findById: async (c: string) => all.get(c) ?? null,
      findByIdRaw: async (c: string) => all.get(c) ?? null,
      findByIds: async () => [...all.values()],
      findAll: async () => [...all.values()],
    },
    chats: { getMessages: async () => ROWS, findById: async () => null, update: async () => null, addMessage: async () => null },
  }
  const repos = new Proxy(special, { get: (target, name) => target[name as string] ?? (target[name as string] = emptyRepo()) })
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  const participants = [seat(70, 'char-a', 'llm', hasHistoryAccess), seat(80, 'char-b', 'llm', true), seat(90, 'char-u', 'user', true)]
  const { formattedMessages } = await buildMessageContext({
    repos, userId: 'u', character: mara, characterParticipant: participants[0],
    chat: createMockChat({ id: id(50), participants: participants as never, contextSummary: null, messageCount: ROWS.length }),
    connectionProfile: { id: 'p', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {} },
    userCharacter: { name: 'Pell', description: '' }, isMultiCharacter: true, participantCharacters: all,
    roleplayTemplate: null, chatSettings: null, newUserMessage: 'Do sit down.', isContinueMode: false,
  } as never, ROWS as never, [])
  return formattedMessages.map((m) => m.content).join('\n')
}

it('without the history, nothing from before the return is sent', async () => {
  const sent = await promptFor(false)
  expect(sent).toContain('SINCE')
  for (const earlier of ['FIRST STAY', 'OWN OLD LINE', 'WHILE AWAY']) expect(sent).not.toContain(earlier)
})

it('with the history, all of it is', async () => {
  const sent = await promptFor(true)
  for (const line of ['FIRST STAY', 'OWN OLD LINE', 'WHILE AWAY', 'SINCE']) expect(sent).toContain(line)
})
