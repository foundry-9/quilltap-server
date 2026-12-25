/**
 * A Courier turn's debts: the informs and letters its bundle carried are marked
 * delivered when the pasted reply is saved, and stay pending when the turn is
 * cancelled (#870).
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

const mockCtx: { user: { id: string }; repos: any } = { user: { id: 'user-1' }, repos: null }
jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, routeCtx: any) => handler(req, mockCtx, await routeCtx.params),
}))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn(async () => ({})) }))
jest.mock('@/lib/services/chat-message', () => ({
  runSwipeRegeneration: jest.fn(),
  streamSwipeRegeneration: jest.fn(),
}))
jest.mock('@/lib/post-office/mailbox', () => ({ markMailAlertsDelivered: jest.fn() }))

import { POST } from '@/server/routes/v1/chats/[id]/messages/[messageId]/route'
import { markMailAlertsDelivered } from '@/lib/post-office/mailbox'

const mockMail = jest.mocked(markMailAlertsDelivered)
const MAIL = { vaultId: 'vault-1', paths: ['Mail/1-from-ottoline.md'] }
const OWED = { informRowIds: ['inform-1', 'inform-2'], mailAlertsOwed: MAIL }

/** What happened, in order: the reply is saved before anything is spent. */
let happened: string[]

function placeholder(pendingExternalDelivery: unknown) {
  return {
    type: 'message', id: 'msg-1', role: 'ASSISTANT', content: '', participantId: 'seat-1', attachments: [],
    pendingExternalPrompt: '# Continuing the conversation', createdAt: '2026-09-25T00:00:00.000Z', pendingExternalDelivery,
  }
}

function setUp(owed: unknown) {
  happened = []
  mockCtx.repos = {
    chats: {
      findById: jest.fn(async () => ({ id: 'chat-1', participants: [{ id: 'seat-1', characterId: 'char-1' }] })),
      getMessages: jest.fn(async () => [placeholder(owed)]),
      updateMessage: jest.fn(async () => { happened.push('saved') }),
      update: jest.fn(async () => undefined),
      deleteMessagesByIds: jest.fn(async () => 1),
    },
    characters: { findById: jest.fn(async () => null) },
    connections: { findById: jest.fn(async () => null) },
    chatInforms: {
      findByChatId: jest.fn(async () => [{ id: 'inform-1' }, { id: 'inform-2' }, { id: 'inform-3' }]),
      markConsumed: jest.fn(async () => { happened.push('informs'); return 2 }),
    },
  }
}

const call = (action: string, body: object = {}) =>
  POST(new Request(`http://localhost/api/v1/chats/chat-1/messages/msg-1?action=${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: 'chat-1', messageId: 'msg-1' }) } as never)
const resolve = () => call('resolve-external-turn', { replyContent: 'She folds the note away.' })

beforeEach(() => {
  jest.clearAllMocks()
  mockMail.mockImplementation(async () => { happened.push('mail') })
})

it('spends the informs and the letters once the reply is saved, and clears the debt', async () => {
  setUp(OWED)
  expect((await resolve()).status).toBe(200)

  expect(happened).toEqual(['saved', 'informs', 'mail'])
  expect(mockCtx.repos.chatInforms.markConsumed).toHaveBeenCalledWith(['inform-1', 'inform-2'], 'msg-1')
  expect(mockMail).toHaveBeenCalledWith(MAIL, { chatId: 'chat-1', via: 'courier-resolve' })
  expect(mockCtx.repos.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'msg-1', expect.objectContaining({
    content: 'She folds the note away.', pendingExternalPrompt: null, pendingExternalDelivery: null,
  }))
})

it('never uses up an inform of another chat, which an imported copy of a parked turn still names', async () => {
  setUp({ informRowIds: ['inform-1', 'inform-of-the-original'], mailAlertsOwed: null })
  expect((await resolve()).status).toBe(200)
  expect(mockCtx.repos.chatInforms.markConsumed).toHaveBeenCalledWith(['inform-1'], 'msg-1')
})

it('leaves both pending when the turn is cancelled', async () => {
  setUp(OWED)
  expect((await call('cancel-external-turn')).status).toBe(200)

  expect(mockCtx.repos.chats.deleteMessagesByIds).toHaveBeenCalledWith('chat-1', ['msg-1'])
  expect(mockCtx.repos.chatInforms.markConsumed).not.toHaveBeenCalled()
  expect(mockMail).not.toHaveBeenCalled()
})

it.each([null, undefined])('resolves a turn that owes nothing (%s), as one parked before the upgrade', async (owed) => {
  setUp(owed)
  expect((await resolve()).status).toBe(200)
  expect(happened).toEqual(['saved'])
})

it('still answers that the reply was saved when neither can be marked', async () => {
  setUp(OWED)
  mockCtx.repos.chatInforms.markConsumed.mockRejectedValue(new Error('locked'))
  mockMail.mockRejectedValue(new Error('gone'))
  expect((await resolve()).status).toBe(200)
  expect(mockCtx.repos.chats.update).toHaveBeenCalledWith('chat-1', expect.objectContaining({ isPaused: false }))
})
