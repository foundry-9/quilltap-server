/**
 * A Courier turn is settled: its pasted reply is saved, or it is cancelled.
 *
 * The chat is set going first, then the reply is saved, cleaned as the seat's
 * own words. Until it is saved a failure is an error and nothing is spent; once
 * it is, the answer is success and each step after it fails alone. The informs
 * and letters its bundle carried are marked delivered when the reply is saved,
 * and stay pending when the turn is cancelled (#870). Either way the
 * conversation render is queued, because the send that parked the turn queued
 * none (#1018).
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

const mockCtx: { user: { id: string }; repos: unknown } = { user: { id: 'user-1' }, repos: null }
jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, routeCtx: any) => handler(req, mockCtx, await routeCtx.params),
}))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
  triggerConversationRender: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn(async () => ({})) }))
jest.mock('@/lib/services/chat-message', () => ({
  runSwipeRegeneration: jest.fn(),
  streamSwipeRegeneration: jest.fn(),
}))
jest.mock('@/lib/post-office/mailbox', () => ({ markMailAlertsDelivered: jest.fn() }))

import { POST } from '@/server/routes/v1/chats/[id]/messages/[messageId]/route'
import { InvalidRowError } from '@/lib/database/repository-errors'
import { markMailAlertsDelivered } from '@/lib/post-office/mailbox'
import {
  triggerConversationRender,
  triggerTurnMemoryExtraction,
} from '@/lib/services/chat-message/memory-trigger.service'
import { useFakeRepositories, type FakeRepositories } from '../../../../../../../../helpers/fake-repositories'
import { sqliteError } from '../../../../../../../../helpers/sqlite-fault'

const mockMail = jest.mocked(markMailAlertsDelivered)
const mockRender = jest.mocked(triggerConversationRender)
const mockExtraction = jest.mocked(triggerTurnMemoryExtraction)
const MAIL = { vaultId: 'vault-1', paths: ['Mail/1-from-ottoline.md'] }
const OWED = { informRowIds: ['inform-1', 'inform-2'], mailAlertsOwed: MAIL }
const ODESSA = { id: 'char-1', name: 'Odessa', aliases: ['Dess'] }
const BARNABY = { id: 'char-2', name: 'Barnaby', aliases: ['Barns'] }
const PROMPT = '# Continuing the conversation'

/** What happened, in order: the reply is saved before anything is spent. */
let happened: string[]
let fake: FakeRepositories
let chat: Record<string, unknown>
/** The parked row as stored; null once it has gone. */
let row: Record<string, unknown> | null

const seat = (id: string, characterId: string, displayOrder: number, more: object = {}) => ({
  id, type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', isActive: true, displayOrder,
  createdAt: '2026-09-01T00:00:00.000Z', ...more,
})
const profile = (id: string) => ({ id, provider: 'COURIER', modelName: 'courier' })

function placeholder(pendingExternalDelivery: unknown) {
  return {
    type: 'message', id: 'msg-1', role: 'ASSISTANT', content: '', participantId: 'seat-1', attachments: [],
    pendingExternalPrompt: PROMPT, createdAt: '2026-09-25T00:00:00.000Z', pendingExternalDelivery,
  }
}

function setUp(owed: unknown, seatOfReply: object = {}) {
  happened = []
  chat = { id: 'chat-1', isPaused: true, participants: [seat('seat-1', 'char-1', 0, seatOfReply), seat('seat-2', 'char-2', 1)] }
  row = placeholder(owed)
  fake = useFakeRepositories({
    chats: {
      findById: (async () => ({ ...chat })) as never,
      findMessage: (async () => (row ? { ...row } : null)) as never,
      updateMessage: (async (_chatId: string, _id: string, patch: object) => {
        if (!row) return null
        row = { ...row, ...patch }
        happened.push('saved')
        return row
      }) as never,
      update: (async (_chatId: string, patch: object) => { chat = { ...chat, ...patch }; return chat }) as never,
      deleteMessagesByIds: async () => { row = null; happened.push('deleted'); return 1 },
    },
    characters: {
      findById: async () => null,
      findByIds: (async () => [ODESSA, BARNABY]) as never,
      findByIdRaw: (async (id: string) => [ODESSA, BARNABY].find((character) => character.id === id) ?? null) as never,
    },
    disguiseTimeline: { findByChatId: async () => [] },
    connections: { findById: async () => null, findDefault: async () => null },
    chatInforms: {
      findByChatId: (async () => [{ id: 'inform-1' }, { id: 'inform-2' }, { id: 'inform-3' }]) as never,
      markConsumed: async () => { happened.push('informs'); return 2 },
    },
  })
  mockCtx.repos = fake.container
}

const call = (action: string, body: object = {}) =>
  POST(new Request(`http://localhost/api/v1/chats/chat-1/messages/msg-1?action=${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: 'chat-1', messageId: 'msg-1' }) } as never)
const resolve = (replyContent = 'She folds the note away.') => call('resolve-external-turn', { replyContent })

/** The chat's record does not take a patch with `column`: the disk stopped answering. Answers how to mend it. */
function failChatWrite(column: string): () => void {
  const write = fake.mocks.chats.update.getMockImplementation()!
  fake.mocks.chats.update.mockImplementation(async (id, patch) => {
    if (column in patch) throw sqliteError('SQLITE_IOERR')
    return write(id, patch)
  })
  return () => { fake.mocks.chats.update.mockImplementation(write) }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockMail.mockImplementation(async () => { happened.push('mail') })
  mockRender.mockImplementation(async () => {})
})

it('spends the informs and the letters once the reply is saved, and clears the debt', async () => {
  setUp(OWED)
  expect((await resolve()).status).toBe(200)

  expect(happened).toEqual(['saved', 'informs', 'mail'])
  expect(fake.mocks.chatInforms.markConsumed).toHaveBeenCalledWith(['inform-1', 'inform-2'], 'msg-1')
  expect(mockMail).toHaveBeenCalledWith(MAIL, { chatId: 'chat-1', via: 'courier-resolve' })
  expect(fake.mocks.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'msg-1', expect.objectContaining({
    content: 'She folds the note away.', pendingExternalPrompt: null, pendingExternalDelivery: null,
  }))
})

it('never uses up an inform of another chat, which an imported copy of a parked turn still names', async () => {
  setUp({ informRowIds: ['inform-1', 'inform-of-the-original'], mailAlertsOwed: null })
  expect((await resolve()).status).toBe(200)
  expect(fake.mocks.chatInforms.markConsumed).toHaveBeenCalledWith(['inform-1'], 'msg-1')
})

it('leaves both pending when the turn is cancelled', async () => {
  setUp(OWED)
  expect((await call('cancel-external-turn')).status).toBe(200)

  expect(fake.mocks.chats.deleteMessagesByIds).toHaveBeenCalledWith('chat-1', ['msg-1'])
  expect(fake.mocks.chatInforms.markConsumed).not.toHaveBeenCalled()
  expect(mockMail).not.toHaveBeenCalled()
})

it.each([null, undefined])('resolves a turn that owes nothing (%s), as one parked before the upgrade', async (owed) => {
  setUp(owed)
  expect((await resolve()).status).toBe(200)
  expect(happened).toEqual(['saved'])
})

it('still answers that the reply was saved when neither can be marked', async () => {
  setUp(OWED)
  fake.failWrite('chatInforms', 'markConsumed')
  mockMail.mockRejectedValue(new Error('gone'))
  expect((await resolve()).status).toBe(200)
  expect(fake.mocks.chats.update).toHaveBeenCalledWith('chat-1', expect.objectContaining({ isPaused: false }))
})

describe('conversation search (#1018)', () => {
  const RENDER = { chatId: 'chat-1', userId: 'user-1' }

  beforeEach(() => {
    setUp(null)
    mockRender.mockImplementation(async () => { happened.push('render') })
  })

  it('queues a render once the pasted reply is saved', async () => {
    fake.mocks.characters.findById.mockResolvedValue({ ...ODESSA, defaultConnectionProfileId: 'profile-1' } as never)
    fake.mocks.connections.findById.mockResolvedValue(profile('profile-1') as never)
    expect((await resolve()).status).toBe(200)

    expect(happened).toEqual(['saved', 'render'])
    expect(mockRender).toHaveBeenCalledWith(mockCtx.repos, RENDER)
    expect(mockExtraction).toHaveBeenCalledTimes(1)
  })

  it('queues it when no connection profile is left at all', async () => {
    fake.mocks.characters.findById.mockResolvedValue({ ...ODESSA, defaultConnectionProfileId: 'profile-1' } as never)
    expect((await resolve()).status).toBe(200)

    expect(fake.mocks.connections.findById).toHaveBeenCalledWith('profile-1')
    expect(mockRender).toHaveBeenCalledTimes(1)
    expect(mockExtraction).not.toHaveBeenCalled()
  })

  it("queues it when the turn is cancelled, for the user's own line", async () => {
    expect((await call('cancel-external-turn')).status).toBe(200)

    expect(happened).toEqual(['deleted', 'render'])
    expect(mockRender).toHaveBeenCalledWith(mockCtx.repos, RENDER)
  })

  it.each(['resolve-external-turn', 'cancel-external-turn'])('queues nothing when %s finds no parked turn', async (action) => {
    row = { ...placeholder(null), pendingExternalPrompt: null }
    expect((await call(action, { replyContent: 'Too late.' })).status).toBe(400)
    row = null
    expect((await call(action, { replyContent: 'Too late.' })).status).toBe(404)

    expect(mockRender).not.toHaveBeenCalled()
  })
})

describe('a failure before the reply is saved', () => {
  beforeEach(() => setUp(OWED))

  const nothingSpent = () => {
    expect(happened).toEqual([])
    expect(mockRender).not.toHaveBeenCalled()
    expect(chat.courierCheckpoints).toBeUndefined()
  }

  it('is an error when the reply cannot be written, spends nothing, and leaves the room waiting', async () => {
    fake.failWrite('chats', 'updateMessage')
    expect((await resolve()).status).toBe(500)
    nothingSpent()
    expect(chat.isPaused).toBe(true)
  })

  it('is an error when the turn has gone by the time the reply is written, and spends nothing', async () => {
    fake.mocks.chats.updateMessage.mockResolvedValue(null)
    expect((await resolve()).status).toBe(404)
    nothingSpent()
  })

  it('is an error when the chat cannot be set going, and the same paste is taken the second time', async () => {
    const mend = failChatWrite('isPaused')
    expect((await resolve()).status).toBe(500)
    nothingSpent()
    expect(row).toMatchObject({ content: '', pendingExternalPrompt: PROMPT })

    mend()
    expect((await resolve()).status).toBe(200)
    expect(row).toMatchObject({ content: 'She folds the note away.' })
  })

  it('does not write over a reply that another window handed in meanwhile', async () => {
    fake.mocks.characters.findById.mockImplementation(async () => {
      row = { ...row, content: 'The first answer.', pendingExternalPrompt: null }
      return null
    })
    expect((await resolve()).status).toBe(400)
    expect(row).toMatchObject({ content: 'The first answer.' })
    nothingSpent()
  })
})

describe('a failure after the reply is saved', () => {
  it('leaves the chat going and answers success when the checkpoint cannot be written', async () => {
    setUp(OWED)
    failChatWrite('courierCheckpoints')
    expect((await resolve()).status).toBe(200)
    expect(chat.isPaused).toBe(false)
    expect(row).toMatchObject({ content: 'She folds the note away.', pendingExternalPrompt: null })
    expect(happened).toEqual(['saved', 'informs', 'mail'])
    expect(mockRender).toHaveBeenCalledTimes(1)
  })

  it('keeps the checkpoint another seat was given while this reply was being saved', async () => {
    setUp(null)
    const save = fake.mocks.chats.updateMessage.getMockImplementation()!
    fake.mocks.chats.updateMessage.mockImplementation(async (chatId, messageId, patch) => {
      chat = { ...chat, courierCheckpoints: { 'char-2': { renderedAt: '2026-09-24T00:00:00.000Z' } } }
      return save(chatId, messageId, patch)
    })
    expect((await resolve()).status).toBe(200)
    expect(Object.keys(chat.courierCheckpoints as object).sort()).toEqual(['char-1', 'char-2'])
  })
})

describe('the words that are filed', () => {
  beforeEach(() => setUp(null))
  const answer = async (reply: string) => (await resolve(reply)).json()

  it("are the seat's own: its name tag goes, and the reply ends where another character's line begins", async () => {
    const said = await answer('[Odessa] I set out two cups.\n\nBarns: Splendid. Is there cake?')
    expect(row).toMatchObject({ content: 'I set out two cups.' })
    expect(said).toMatchObject({ resolved: true, cutAt: 'Barns' })
  })

  it('are the whole paste when nobody else speaks in it, and nothing is said of a cut', async () => {
    const said = await answer('Dess: I told Barnaby: no cake.')
    expect(row).toMatchObject({ content: 'I told Barnaby: no cake.' })
    expect(said).toMatchObject({ resolved: true, cutAt: null })
  })

  it.each(['   ', '[Odessa]  '])('are never none: a paste of %j is refused and the turn goes on waiting', async (paste) => {
    expect((await resolve(paste)).status).toBe(400)
    expect(row).toMatchObject({ content: '', pendingExternalPrompt: PROMPT })
    expect(chat.isPaused).toBe(true)
  })
})

describe('the profile the work after the reply runs on', () => {
  /** Only these profiles are there; `the-default` is the one marked default. */
  const there = (...ids: string[]) => {
    fake.mocks.connections.findById.mockImplementation((async (id: string) => (ids.includes(id) ? profile(id) : null)) as never)
  }
  const ranOn = () => mockExtraction.mock.calls.map(([, options]) => options.connectionProfile.id)

  beforeEach(() => {
    setUp(null, { connectionProfileId: 'of-the-seat' })
    fake.mocks.characters.findById.mockResolvedValue({ ...ODESSA, defaultConnectionProfileId: 'of-the-character' } as never)
    fake.mocks.connections.findDefault.mockResolvedValue(profile('the-default') as never)
  })

  it.each([
    ["the seat's own", ['of-the-seat', 'of-the-character'], 'of-the-seat'],
    ["the character's default when the seat's is gone", ['of-the-character'], 'of-the-character'],
    ['the default profile when both are gone', [], 'the-default'],
  ])('is %s', async (_which, ids, expected) => {
    there(...ids)
    expect((await resolve()).status).toBe(200)
    expect(ranOn()).toEqual([expected])
  })

  it("is the next one when the seat's is damaged, which is no reason to refuse the reply", async () => {
    fake.mocks.connections.findById.mockImplementation(async (id) => {
      if (id === 'of-the-seat') throw new InvalidRowError('connection_profiles', id, ['provider: Required'])
      return profile(id) as never
    })
    expect((await resolve()).status).toBe(200)
    expect(ranOn()).toEqual(['of-the-character'])
  })

  it.each([
    ["the seat's", 'connections', 'findById'],
    ["the character's", 'characters', 'findById'],
    ['the default', 'connections', 'findDefault'],
  ] as const)('is never another one because %s could not be read: the paste is refused and the turn goes on waiting', async (_whose, key, method) => {
    fake.failReads(key, method as never)
    expect((await resolve()).status).toBe(500)
    expect(mockExtraction).not.toHaveBeenCalled()
    expect(row).toMatchObject({ content: '', pendingExternalPrompt: PROMPT })
    expect(chat.isPaused).toBe(true)
  })
})

it.each(['resolve-external-turn', 'cancel-external-turn'])('%s does not say that a chat it could not read is gone', async (action) => {
  setUp(OWED)
  fake.failReads('chats', 'findById')
  expect((await call(action, { replyContent: 'She folds the note away.' })).status).toBe(500)
  expect(row).toMatchObject({ pendingExternalPrompt: PROMPT })
  expect(happened).toEqual([])
})

it('a cancel that cannot set the chat going removes nothing, so it can be tried again', async () => {
  setUp(OWED)
  const mend = failChatWrite('isPaused')
  expect((await call('cancel-external-turn')).status).toBe(500)
  expect(row).not.toBeNull()

  mend()
  expect((await call('cancel-external-turn')).status).toBe(200)
  expect(row).toBeNull()
  expect(chat.isPaused).toBe(false)
})
