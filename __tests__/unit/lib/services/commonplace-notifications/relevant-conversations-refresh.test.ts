/**
 * Who the recalled conversations are for. They come from one character's own
 * vault, so in a chat with more than one seat they are whispered to that seat,
 * also when it is the only one a model plays.
 */

jest.mock('@/lib/memory/recall/conversations', () => ({
  ...jest.requireActual('@/lib/memory/recall/conversations'),
  searchVaultConversationSummaries: jest.fn(),
}))

import { refreshRelevantConversationsOnFold } from '@/lib/services/commonplace-notifications/relevant-conversations-refresh'
import { searchVaultConversationSummaries } from '@/lib/memory/recall/conversations'
import type { MessageEvent } from '@/lib/schemas/types'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'

const seat = (id: string, over: Record<string, unknown> = {}) => ({
  id, characterId: `char-${id}`, type: 'CHARACTER', status: 'active', controlledBy: 'llm', displayOrder: 0, ...over,
})
const OPERATOR = seat('ada', { controlledBy: 'user' })

const standing = (id: string, targetParticipantIds: string[] | null, systemKind = 'relevant-conversations') => ({
  type: 'message', id, role: 'ASSISTANT', content: id, attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
  systemSender: 'commonplaceBook', systemKind, targetParticipantIds,
}) as unknown as MessageEvent

let repos: FakeRepositories
let rows: MessageEvent[]

function primeChat(participants: unknown[], before: MessageEvent[] = []) {
  rows = [...before]
  repos = useFakeRepositories({
    chats: {
      findById: (async () => ({ id: 'chat-1', participants })) as never,
      getMessages: (async () => [...rows]) as never,
      addMessage: (async (_chatId: string, message: MessageEvent) => { rows.push(message); return message }) as never,
      deleteMessagesByIds: (async (_chatId: string, ids: string[]) => {
        rows = rows.filter(row => !ids.includes(row.id))
        return ids.length
      }) as never,
    },
  })
}

const fold = () => refreshRelevantConversationsOnFold({ chatId: 'chat-1', summary: 'They spoke of the mill.', userId: 'user-1' })
const targets = () => rows.map(row => row.targetParticipantIds ?? null)

beforeEach(() => {
  jest.mocked(searchVaultConversationSummaries).mockReset().mockResolvedValue([
    { conversationId: '11111111-1111-4111-8111-111111111111', title: 'Tea at the mill', summary: 'Tea.', score: 0.9 },
  ] as never)
})

it('whispers them to the one model seat beside the operator\'s', async () => {
  primeChat([OPERATOR, seat('percival')])
  await fold()
  expect(targets()).toEqual([['percival']])
})

it.each(['absent', 'removed'])('whispers them when the only other seat is %s, as a turn does', async (status) => {
  primeChat([seat('percival'), seat('inez', { status })])
  await fold()
  expect(targets()).toEqual([['percival']])
})

it('whispers to each of several model seats', async () => {
  primeChat([seat('percival'), seat('inez')])
  await fold()
  expect(targets()).toEqual([['percival'], ['inez']])
})

it('leaves them untargeted for a seat that has the chat to itself', async () => {
  primeChat([seat('percival')], [standing('old', null)])
  await fold()
  expect(targets()).toEqual([null])
  expect(rows[0].id).not.toBe('old')
})

it('sweeps the seat\'s earlier list and one left for the whole room, and nothing else', async () => {
  primeChat([OPERATOR, seat('percival')], [
    standing('public', null),
    standing('percivals', ['percival']),
    standing('anothers', ['inez']),
    standing('another-kind', null, 'memory-recap'),
  ])
  await fold()
  expect(rows.map(row => row.id)).toEqual(['anothers', 'another-kind', expect.any(String)])
  expect(rows[2].targetParticipantIds).toEqual(['percival'])
})

it('keeps the earlier list when the new one could not be posted', async () => {
  primeChat([OPERATOR, seat('percival')], [standing('public', null)])
  repos.failWrite('chats', 'addMessage')
  await fold()
  expect(rows.map(row => row.id)).toEqual(['public'])
})
