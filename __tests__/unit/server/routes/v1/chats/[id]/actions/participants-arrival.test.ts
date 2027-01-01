/**
 * Add Participant hands every arriving seat to the one arrival
 * (`seatArrival`, D4 of the opening spec): a new seat is dressed fresh, a
 * returning seat keeps what it had on unless a new outfit was sent, and a
 * watched join (`narrate: true`) answers with the Green Room's stream.
 * `seatArrival` itself is tested in `__tests__/unit/lib/chat/opening/arrival.test.ts`.
 */

jest.mock('@/lib/logger', () => ({
  logger: (() => { const l: Record<string, unknown> = { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }; l.child = jest.fn(() => l); return l })(),
}))

const handleAddParticipant = jest.fn()
jest.mock('@/server/routes/v1/chats/[id]/helpers', () => ({
  enrichParticipant: jest.fn(async (p: unknown) => p),
  handleAddParticipant: (...args: unknown[]) => handleAddParticipant(...args),
  handleParticipantUpdate: jest.fn(),
  handleRemoveParticipant: jest.fn(),
  resolveParticipantCharacterName: jest.fn(async () => 'Echo'),
  resolveSeatNameInForce: jest.fn(async (_chat: unknown, _participantId: unknown, fallback: string) => fallback),
}))

jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostRemoveAnnouncement: jest.fn(),
  postHostJoinScenarioAnnouncement: jest.fn(),
}))

const seatArrival = jest.fn()
jest.mock('@/lib/chat/opening/arrival', () => ({
  prepareArrival: jest.fn(async () => ({ row: null, ledger: 'as the seat is saved with it', sourceChat: null })),
  saveArrivingSeat: (_chatId: unknown, _prepared: unknown, save: () => unknown) => save(),
  seatArrival: (...args: unknown[]) => seatArrival(...args),
}))

const withdrawUnreadableSummaryCopies = jest.fn()
jest.mock('@/lib/chat/summary-vault-copies', () => ({
  withdrawUnreadableSummaryCopies: (...args: unknown[]) => withdrawUnreadableSummaryCopies(...args),
}))

import { postHostJoinScenarioAnnouncement } from '@/lib/services/host-notifications/writer'

const { handleAddParticipantAction } = require('@/server/routes/v1/chats/[id]/actions/participants')

const chatId = '33333333-3333-4333-8333-333333333333'
const partA = '11111111-1111-4111-8111-111111111111'
const partB = '22222222-2222-4222-8222-222222222222'
const charA = '44444444-4444-4444-8444-444444444444'
const charB = '55555555-5555-4555-8555-555555555555'
const userId = 'user-1'
/** The one connection profile that is still there, besides the default. */
const LIVE = '77777777-7777-4777-8777-777777777777'
const DELETED = '88888888-8888-4888-8888-888888888888'

const makeRequest = (body: unknown): any => ({ json: async () => body })

function makeRepos(overrides: Record<string, unknown> = {}): any {
  return {
    chats: { updateParticipant: jest.fn(), ...overrides },
    characters: { findById: jest.fn(async (id: string) => ({ id, name: 'Echo' })) },
    connections: {
      findById: jest.fn(async (id: string) => (id === LIVE ? { id } : null)),
      findDefault: jest.fn(async () => ({ id: 'prof-default', name: 'House' })),
      findAll: jest.fn(async () => []),
    },
  }
}

const baseChat = {
  id: chatId,
  projectId: null,
  participants: [{ id: partA, type: 'CHARACTER', characterId: charA, controlledBy: 'llm', status: 'active' }],
}

describe('add-participant → the one arrival', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    seatArrival.mockResolvedValue(undefined)
  })

  it('dresses a new seat fresh, with no outfit chosen (the server rule decides)', async () => {
    handleAddParticipant.mockResolvedValue({
      chat: { ...baseChat, participants: [...baseChat.participants, { id: partB, type: 'CHARACTER', characterId: charB, controlledBy: 'llm', status: 'active' }] },
    })
    const repos = makeRepos()
    const res = await handleAddParticipantAction(makeRequest({ type: 'CHARACTER', characterId: charB }), chatId, baseChat, { user: { id: userId }, repos })

    expect(res.status).toBe(201)
    expect(seatArrival).toHaveBeenCalledTimes(1)
    expect(seatArrival).toHaveBeenCalledWith(repos, chatId,
      { characterId: charB, outfitSelection: undefined, redress: true },
      expect.objectContaining({ source: 'participant-added', userId }))
  })

  it('lets a returning seat keep what it had on when nothing new was sent', async () => {
    const removed = { id: partB, type: 'CHARACTER', characterId: charB, controlledBy: 'llm', status: 'removed' }
    const chat = { ...baseChat, participants: [...baseChat.participants, removed] }
    const updatedChat = { ...chat, participants: [chat.participants[0], { ...removed, status: 'active' }] }
    const repos = makeRepos({ updateParticipant: jest.fn(async () => updatedChat) })

    const res = await handleAddParticipantAction(makeRequest({ type: 'CHARACTER', characterId: charB }), chatId, chat, { user: { id: userId }, repos })

    expect(res.status).toBe(200)
    expect(seatArrival).toHaveBeenCalledWith(repos, chatId,
      expect.objectContaining({ characterId: charB, redress: false }),
      expect.objectContaining({ source: 'participant-added' }))
  })

  it.each([true, false])('asks a returning seat again about the history (now %s), and tells it how it came back either way', async (hasHistoryAccess) => {
    const removed = { id: partB, type: 'CHARACTER', characterId: charB, controlledBy: 'llm', status: 'removed', hasHistoryAccess: !hasHistoryAccess }
    const chat = { ...baseChat, participants: [...baseChat.participants, removed] }
    const updateParticipant = jest.fn(async (_c: string, _p: string, patch: object) => ({ ...chat, participants: [chat.participants[0], { ...removed, ...patch }] }))
    const order: string[] = []
    seatArrival.mockImplementation(async () => { order.push('arrival') })
    jest.mocked(postHostJoinScenarioAnnouncement).mockImplementation(async () => { order.push('note'); return null })

    const res = await handleAddParticipantAction(
      makeRequest({ type: 'CHARACTER', characterId: charB, hasHistoryAccess, joinScenario: 'In from the rain.' }),
      chatId, chat, { user: { id: userId }, repos: makeRepos({ updateParticipant }) },
    )
    expect((await res.json()).participant).toMatchObject({ status: 'active', hasHistoryAccess, joinScenario: 'In from the rain.' })
    expect(postHostJoinScenarioAnnouncement).toHaveBeenCalledWith({ chatId, characterName: 'Echo', targetParticipantId: partB, joinScenario: 'In from the rain.' })
    // Without the history, a summary written while it was away is taken from its vault.
    expect(withdrawUnreadableSummaryCopies).toHaveBeenCalledTimes(hasHistoryAccess ? 0 : 1)
    // The note comes after the welcome, which is where the seat's history begins.
    expect(order).toEqual(['arrival', 'note'])
  })

  it('narrates a watched join as a Green Room stream', async () => {
    handleAddParticipant.mockResolvedValue({
      chat: { ...baseChat, participants: [...baseChat.participants, { id: partB, type: 'CHARACTER', characterId: charB, controlledBy: 'llm', status: 'active' }] },
    })
    seatArrival.mockImplementation(async (_r: unknown, _c: unknown, _s: unknown, opts: { narrator: { log: (m: string) => void } }) => {
      opts.narrator.log('Echo settles on a velvet waistcoat.')
    })
    const res = await handleAddParticipantAction(
      makeRequest({ type: 'CHARACTER', characterId: charB, narrate: true }),
      chatId, baseChat, { user: { id: userId }, repos: makeRepos() },
    )

    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const text = await new Response(res.body).text()
    const frames = text.split('\n\n').filter(Boolean).map((l) => JSON.parse(l.slice(6)))
    expect(frames.map((f) => f.greenRoom.event)).toEqual(['phase', 'status', 'log', 'done'])
    expect(frames[2].greenRoom.message).toBe('Echo settles on a velvet waistcoat.')
  })
})

describe('a returning seat, before it is written', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    seatArrival.mockResolvedValue(undefined)
  })

  /** Bring back a removed seat that holds `stored`, and answer what was written for it. */
  async function comeBack(stored: object, body: object = {}, change: (repos: any) => void = () => {}) {
    const removed = { id: partB, type: 'CHARACTER', characterId: charB, controlledBy: 'llm', status: 'removed', ...stored }
    const chat = { ...baseChat, participants: [...baseChat.participants, removed] }
    const updateParticipant = jest.fn(async (_c: string, _p: string, patch: object) => ({ ...chat, participants: [chat.participants[0], { ...removed, ...patch }] }))
    const repos = makeRepos({ updateParticipant })
    change(repos)
    const res = await handleAddParticipantAction(makeRequest({ type: 'CHARACTER', characterId: charB, ...body }), chatId, chat, { user: { id: userId }, repos })
    return { res, written: updateParticipant.mock.calls[0]?.[2] as { connectionProfileId?: string | null } | undefined }
  }

  it('gets the default profile when its own was deleted', async () => {
    const { res, written } = await comeBack({ connectionProfileId: DELETED })
    expect(res.status).toBe(200)
    expect(written?.connectionProfileId).toBe('prof-default')
  })

  it('gets the default profile when the one asked for was deleted', async () => {
    const { written } = await comeBack({ connectionProfileId: LIVE }, { connectionProfileId: DELETED })
    expect(written?.connectionProfileId).toBe('prof-default')
  })

  it('keeps a profile that is still there', async () => {
    expect((await comeBack({ connectionProfileId: LIVE })).written?.connectionProfileId).toBe(LIVE)
  })

  it("gets the character's own default when it held none", async () => {
    const { written } = await comeBack({ connectionProfileId: null }, {}, (repos) => {
      repos.characters.findById.mockResolvedValue({ id: charB, name: 'Echo', defaultConnectionProfileId: LIVE })
    })
    expect(written?.connectionProfileId).toBe(LIVE)
  })

  it('is refused when there is no profile left to give it', async () => {
    const { res, written } = await comeBack({ connectionProfileId: DELETED }, {}, (repos) => {
      repos.connections.findDefault.mockResolvedValue(null)
    })
    expect(res.status).toBe(404)
    expect(written).toBeUndefined()
    expect(seatArrival).not.toHaveBeenCalled()
  })

  it('needs no profile when the operator plays it, and keeps no deleted one', async () => {
    const { res, written } = await comeBack({ connectionProfileId: DELETED, controlledBy: 'user' })
    expect(res.status).toBe(200)
    expect(written?.connectionProfileId).toBeNull()
  })

  it('is refused when the character has been archived or deleted', async () => {
    for (const [found, status] of [[{ id: charB, name: 'Echo', archivedAt: '2026-01-01T00:00:00.000Z' }, 409], [null, 404]] as const) {
      const { res, written } = await comeBack({ connectionProfileId: LIVE }, {}, (repos) => repos.characters.findById.mockResolvedValue(found))
      expect(res.status).toBe(status)
      expect(written).toBeUndefined()
    }
    expect(seatArrival).not.toHaveBeenCalled()
  })
})
