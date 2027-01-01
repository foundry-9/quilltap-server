import { describe, expect, it, jest, beforeEach } from '@jest/globals'

jest.mock('@/lib/logger', () => ({
  logger: (() => { const l: Record<string, unknown> = { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }; l.child = jest.fn(() => l); return l })(),
}))

/** What a save leaves in the conversion it is handed: another window may have converted the room first. */
let converts = true
const saves = (conversion: unknown) => { if (conversion) (conversion as { converted: boolean }).converted = converts }
beforeEach(() => { converts = true })

const resolveParticipantCharacterName = jest.fn(async (..._args: unknown[]) => 'Echo')
const handleRemoveParticipant = jest.fn()
const handleParticipantUpdate = jest.fn()
const handleAddParticipant = jest.fn()
const validateParticipantUpdate = jest.fn(async (..._args: unknown[]): Promise<unknown> => null)
/** What each seat goes by now, as the disguise ledger has it. */
const wearing = new Map<string, string>()
const resolveSeatNameInForce = jest.fn(async (_chat: unknown, participantId: string, fallback: string) => wearing.get(participantId) ?? fallback)
jest.mock('@/server/routes/v1/chats/[id]/helpers', () => ({
  enrichParticipant: jest.fn(async (p: unknown) => p),
  handleAddParticipant: (...args: unknown[]) => { saves(args[5]); return handleAddParticipant(...args) },
  handleParticipantUpdate: (...args: unknown[]) => { saves(args[4]); return handleParticipantUpdate(...args) },
  handleRemoveParticipant: (...args: unknown[]) => handleRemoveParticipant(...args),
  readParticipantNotice: jest.fn(),
  resolveParticipantCharacterName: (...args: unknown[]) => resolveParticipantCharacterName(...args),
  resolveSeatNameInForce: (...args: [unknown, string, string]) => resolveSeatNameInForce(...args),
  validateParticipantUpdate: (...args: unknown[]) => validateParticipantUpdate(...args),
}))

const postHostRoomConvertedAnnouncement = jest.fn(async (..._args: unknown[]) => null)
jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostAddAnnouncement: jest.fn(),
  postHostRemoveAnnouncement: jest.fn(),
  postHostJoinScenarioAnnouncement: jest.fn(),
  postHostRoomConvertedAnnouncement: (...args: unknown[]) => postHostRoomConvertedAnnouncement(...args),
}))

const seatArrival = jest.fn(async (..._args: unknown[]) => undefined)
jest.mock('@/lib/chat/opening/arrival', () => ({
  prepareArrival: jest.fn(async () => ({ row: null, ledger: 'as the seat is saved with it', sourceChat: null })),
  saveArrivingSeat: (_chatId: unknown, _prepared: unknown, save: () => unknown, conversion: unknown) => { saves(conversion); return save() },
  seatArrival: (...args: unknown[]) => seatArrival(...args),
}))

const settleConvertedRoom = jest.fn(async (..._args: unknown[]) => undefined)
jest.mock('@/lib/services/chat-message/autonomous-room.service', () => ({
  settleConvertedRoom: (...args: unknown[]) => settleConvertedRoom(...args),
}))

const compileAllIdentityStacks = jest.fn()
jest.mock('@/lib/services/system-prompt-compiler/compiler', () => ({
  compileIdentityStackForParticipant: jest.fn(),
  compileAllIdentityStacks: (...args: unknown[]) => compileAllIdentityStacks(...args),
}))

jest.mock('@/lib/wardrobe/apply-outfit-selections', () => ({
  applyOutfitSelections: jest.fn(),
}))

jest.mock('@/lib/llm/cheap-llm', () => ({
  buildCheapLLMConfig: jest.fn(() => ({})),
}))

jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({
  resolveProjectMountPointIds: jest.fn(async () => ({ mountPointIds: [], unread: [] })),
}))

jest.mock('@/lib/wardrobe/avatar-generation', () => ({
  triggerAvatarGenerationIfEnabled: jest.fn(),
}))

const {
  handleImpersonate,
  handleStopImpersonate,
  handleRemoveParticipantAction,
  handleAddParticipantAction,
  handleUpdateParticipantAction,
} = require('@/server/routes/v1/chats/[id]/actions/participants')

const chatId = '33333333-3333-4333-8333-333333333333'
const partA = '11111111-1111-4111-8111-111111111111'
const partB = '22222222-2222-4222-8222-222222222222'
const profile9 = '99999999-9999-4999-8999-999999999999'

function makeRequest(body: unknown): any {
  return { json: async () => body }
}

describe('impersonation actions overlay controlledBy without moving it (Bug 44)', () => {
  beforeEach(() => { jest.clearAllMocks() })

  it('handleImpersonate records the overlay and leaves controlledBy untouched', async () => {
    const chat = {
      id: chatId,
      participants: [{ id: partA, type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', status: 'active' }],
      impersonatingParticipantIds: [],
      activeTypingParticipantId: null,
    }
    // addImpersonation records the id + sets the active typing participant. The
    // seat's `controlledBy` stays exactly where it was — impersonation is a
    // behavior overlay, not an ownership change (Bug 44).
    const updatedChat = {
      ...chat,
      impersonatingParticipantIds: [partA],
      activeTypingParticipantId: partA,
    }
    const repos: any = {
      chats: {
        updateParticipant: jest.fn(),
        addImpersonation: jest.fn().mockResolvedValue(updatedChat),
      },
    }

    const res = await handleImpersonate(makeRequest({ participantId: partA }), chatId, chat, { user: { id: 'u1' }, repos })
    const body = await res.json()

    expect(repos.chats.addImpersonation).toHaveBeenCalledWith(chatId, partA, undefined)
    // No column moves, no identity-stack churn.
    expect(repos.chats.updateParticipant).not.toHaveBeenCalled()
    expect(compileAllIdentityStacks).not.toHaveBeenCalled()
    // The seat is still LLM-owned; only the overlay records who is typing.
    expect(updatedChat.participants[0].controlledBy).toBe('llm')
    expect(body.impersonatingParticipantIds).toEqual([partA])
    expect(body.activeTypingParticipantId).toBe(partA)
  })

  it('handleStopImpersonate clears the overlay with nothing to restore', async () => {
    // The seat stayed LLM-owned throughout the impersonation (Bug 44 overlay).
    const chat = {
      id: chatId,
      participants: [{ id: partA, type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', status: 'active' }],
      impersonatingParticipantIds: [partA],
      activeTypingParticipantId: partA,
    }
    const afterRemove = { ...chat, impersonatingParticipantIds: [], activeTypingParticipantId: null }
    const repos: any = {
      chats: {
        removeImpersonation: jest.fn().mockResolvedValue(afterRemove),
        updateParticipant: jest.fn(),
      },
      connections: { findById: jest.fn() },
    }

    const res = await handleStopImpersonate(makeRequest({ participantId: partA }), chatId, chat, { user: { id: 'u1' }, repos })
    const body = await res.json()

    expect(repos.chats.removeImpersonation).toHaveBeenCalledWith(chatId, partA)
    // Nothing to hand back: no controlledBy write, no recompile.
    expect(repos.chats.updateParticipant).not.toHaveBeenCalled()
    expect(compileAllIdentityStacks).not.toHaveBeenCalled()
    expect(body.impersonatingParticipantIds).toEqual([])
  })

  it('handleStopImpersonate with a chosen profile reassigns the seat (profile only, no controlledBy)', async () => {
    const chat = {
      id: chatId,
      participants: [{ id: partA, type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', status: 'active' }],
      impersonatingParticipantIds: [partA],
      activeTypingParticipantId: partA,
    }
    const afterRemove = { ...chat, impersonatingParticipantIds: [], activeTypingParticipantId: null }
    const afterReassign = {
      ...afterRemove,
      participants: [{ ...chat.participants[0], connectionProfileId: profile9 }],
    }
    const repos: any = {
      chats: {
        removeImpersonation: jest.fn().mockResolvedValue(afterRemove),
        updateParticipant: jest.fn().mockResolvedValue(afterReassign),
      },
      connections: { findById: jest.fn().mockResolvedValue({ id: profile9 }) },
    }

    const res = await handleStopImpersonate(
      makeRequest({ participantId: partA, newConnectionProfileId: profile9 }),
      chatId,
      chat,
      { user: { id: 'u1' }, repos },
    )
    await res.json()

    expect(repos.chats.removeImpersonation).toHaveBeenCalledWith(chatId, partA)
    // A deliberate seat reassignment — profile only, controlledBy never moves.
    expect(repos.chats.updateParticipant).toHaveBeenCalledWith(chatId, partA, { connectionProfileId: profile9 })
    expect(compileAllIdentityStacks).not.toHaveBeenCalled()
  })
})

describe('remove-participant returns a fresh chat after impersonation cleanup (Bug 24)', () => {
  beforeEach(() => { jest.clearAllMocks() })

  it('returns the post-cleanup chat, not the stale one still listing the removed id', async () => {
    // The chat handed to the action still has two present characters (removal allowed).
    const chat = {
      id: chatId,
      participants: [
        { id: partA, type: 'CHARACTER', characterId: 'char-1', controlledBy: 'user', status: 'active', isActive: true },
        { id: partB, type: 'CHARACTER', characterId: 'char-2', controlledBy: 'llm', status: 'active', isActive: true },
      ],
    }
    // handleRemoveParticipant returns a chat that STILL lists partA in impersonation
    // (the cleanup update runs afterwards).
    const staleChat = {
      id: chatId,
      participants: chat.participants,
      impersonatingParticipantIds: [partA],
      activeTypingParticipantId: partA,
    }
    handleRemoveParticipant.mockResolvedValue({ chat: staleChat })

    const cleanedChat = {
      id: chatId,
      participants: chat.participants,
      impersonatingParticipantIds: [],
      activeTypingParticipantId: null,
    }
    const repos: any = {
      chats: { update: jest.fn().mockResolvedValue(cleanedChat) },
      characters: { findById: jest.fn().mockResolvedValue({ id: 'char-1', name: 'Echo' }) },
    }

    const res = await handleRemoveParticipantAction(
      makeRequest({ participantId: partA }),
      chatId,
      chat,
      { user: { id: 'u1' }, repos },
    )
    const body = await res.json()

    expect(repos.chats.update).toHaveBeenCalled()
    // The response reflects the cleanup: partA is gone from impersonation.
    expect(body.chat.impersonatingParticipantIds).toEqual([])
    expect(body.chat.activeTypingParticipantId).toBeNull()
  })
})

describe('taking a character in an autonomous room converts it, after a confirmation (#671)', () => {
  beforeEach(() => { jest.clearAllMocks() })

  const room = () => ({
    id: chatId,
    chatType: 'autonomous',
    participants: [
      { id: partA, type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', status: 'active' },
      { id: partB, type: 'CHARACTER', characterId: 'char-2', controlledBy: 'llm', status: 'active' },
    ],
    impersonatingParticipantIds: [],
    activeTypingParticipantId: null,
  })

  it('refuses to impersonate without convertToSalon, and changes nothing', async () => {
    const repos: any = { chats: { addImpersonation: jest.fn() } }
    const res = await handleImpersonate(makeRequest({ participantId: partA }), chatId, room(), { user: { id: 'u1' }, repos })
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('AUTONOMOUS_ROOM_CONVERSION_REQUIRED')
    expect(settleConvertedRoom).not.toHaveBeenCalled()
    expect(repos.chats.addImpersonation).not.toHaveBeenCalled()
  })

  it('converts, impersonates and has the Host say so with convertToSalon', async () => {
    const after = { ...room(), chatType: 'salon', impersonatingParticipantIds: [partA], activeTypingParticipantId: partA }
    const addImpersonation = jest.fn(async (_chat: string, _seat: string, saved: { convertRoom: unknown }) => { saves(saved.convertRoom); return after })
    const impersonate = () => handleImpersonate(
      makeRequest({ participantId: partA, convertToSalon: true }), chatId, room(), { user: { id: 'u1' }, repos: { chats: { addImpersonation } } },
    )
    expect((await impersonate()).status).toBe(200)
    expect(addImpersonation).toHaveBeenCalledWith(chatId, partA, { convertRoom: { converted: true } })
    expect(settleConvertedRoom).toHaveBeenCalledWith(chatId)
    expect(postHostRoomConvertedAnnouncement).toHaveBeenCalledWith({ chatId, characterNames: ['Echo'] })
    // The same again, when the save finds the room converted already.
    converts = false
    expect((await impersonate()).status).toBe(200)
    expect(settleConvertedRoom).toHaveBeenCalledTimes(1)
    expect(postHostRoomConvertedAnnouncement).toHaveBeenCalledTimes(1)
  })

  it('impersonates in an ordinary chat with no conversion', async () => {
    const chat = { ...room(), chatType: 'salon' }
    const repos: any = { chats: { addImpersonation: jest.fn().mockResolvedValue(chat) } }
    await handleImpersonate(makeRequest({ participantId: partA }), chatId, chat, { user: { id: 'u1' }, repos })
    expect(settleConvertedRoom).not.toHaveBeenCalled()
    expect(postHostRoomConvertedAnnouncement).not.toHaveBeenCalled()
  })

  it('refuses to hand a seat to the operator without convertToSalon', async () => {
    const repos: any = { chats: { findById: jest.fn().mockResolvedValue(room()) } }
    const res = await handleUpdateParticipantAction(
      makeRequest({ participantId: partA, controlledBy: 'user' }), chatId, { user: { id: 'u1' }, repos },
    )
    expect(res.status).toBe(409)
    expect(handleParticipantUpdate).not.toHaveBeenCalled()
  })

  it('converts and hands the seat over with convertToSalon, never passing the flag on as a field', async () => {
    const after = { ...room(), chatType: 'salon' }
    after.participants[0] = { ...after.participants[0], controlledBy: 'user' }
    handleParticipantUpdate.mockResolvedValue({ chat: after } as never)
    const repos: any = { chats: { findById: jest.fn().mockResolvedValue(room()) } }
    const res = await handleUpdateParticipantAction(
      makeRequest({ participantId: partA, controlledBy: 'user', convertToSalon: true }), chatId, { user: { id: 'u1' }, repos },
    )
    expect(res.status).toBe(200)
    expect(settleConvertedRoom).toHaveBeenCalledWith(chatId)
    expect(handleParticipantUpdate.mock.calls[0][1]).not.toHaveProperty('convertToSalon')
    expect(postHostRoomConvertedAnnouncement).toHaveBeenCalled()
  })

  it('refuses to add a character the operator plays without convertToSalon', async () => {
    const repos: any = { characters: { findById: jest.fn().mockResolvedValue({ id: 'char-3', controlledBy: 'llm' }) } }
    const res = await handleAddParticipantAction(
      makeRequest({ type: 'CHARACTER', characterId: '44444444-4444-4444-8444-444444444444', controlledBy: 'user' }),
      chatId, room(), { user: { id: 'u1' }, repos },
    )
    expect(res.status).toBe(409)
    expect(handleAddParticipant).not.toHaveBeenCalled()
  })

  it('refuses a persona that would arrive played through its own flag', async () => {
    const repos: any = { characters: { findById: jest.fn().mockResolvedValue({ id: 'char-3', controlledBy: 'user' }) } }
    const res = await handleAddParticipantAction(
      makeRequest({ type: 'CHARACTER', characterId: '44444444-4444-4444-8444-444444444444' }),
      chatId, room(), { user: { id: 'u1' }, repos },
    )
    expect(res.status).toBe(409)
  })

  // #688: the conversion cannot be undone, so a refused seat change must be
  // refused before the gate converts anything.
  it('refuses a stale image profile before converting the room', async () => {
    validateParticipantUpdate.mockResolvedValueOnce({ error: 'Image profile not found', status: 404 })
    const repos: any = { chats: { findById: jest.fn().mockResolvedValue(room()) } }
    const res = await handleUpdateParticipantAction(
      makeRequest({
        participantId: partA, controlledBy: 'user', convertToSalon: true,
        imageProfileId: '55555555-5555-4555-8555-555555555555',
      }),
      chatId, { user: { id: 'u1' }, repos },
    )
    expect(res.status).toBe(404)
    expect(settleConvertedRoom).not.toHaveBeenCalled()
    expect(handleParticipantUpdate).not.toHaveBeenCalled()
    expect(postHostRoomConvertedAnnouncement).not.toHaveBeenCalled()
  })

  it('refuses an unknown character before converting the room', async () => {
    const repos: any = { characters: { findById: jest.fn().mockResolvedValue(null) } }
    const res = await handleAddParticipantAction(
      makeRequest({
        type: 'CHARACTER', characterId: '44444444-4444-4444-8444-444444444444', controlledBy: 'user', convertToSalon: true,
      }),
      chatId, room(), { user: { id: 'u1' }, repos },
    )
    expect(res.status).toBe(404)
    expect(settleConvertedRoom).not.toHaveBeenCalled()
    expect(handleAddParticipant).not.toHaveBeenCalled()
  })
})

describe('the notice that a room became an ordinary chat names the seat as the room knows it', () => {
  const newcomer = '44444444-4444-4444-8444-444444444444'
  const partC = '66666666-6666-4666-8666-666666666666'
  const room = (extra: object[] = []) => ({
    id: chatId,
    chatType: 'autonomous',
    participants: [
      { id: partA, type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', status: 'active' },
      { id: partB, type: 'CHARACTER', characterId: 'char-2', controlledBy: 'llm', status: 'active' },
      ...extra,
    ],
    impersonatingParticipantIds: [],
    activeTypingParticipantId: null,
  })
  const joiner = (status: string) => ({ id: partC, type: 'CHARACTER', characterId: newcomer, controlledBy: 'user', status })
  const add = (chat: object, repos: object, more: object = {}) =>
    handleAddParticipantAction(
      makeRequest({
        type: 'CHARACTER', characterId: newcomer, controlledBy: 'user', convertToSalon: true,
        disguiseSelection: { characterId: newcomer, mode: 'previous_chat' }, ...more,
      }),
      chatId, chat, { user: { id: 'u1' }, repos },
    )
  const characters = { findById: jest.fn(async () => ({ id: newcomer, name: 'Echo', controlledBy: 'llm' })) }
  const connections = { findById: jest.fn(async () => null), findDefault: jest.fn(async () => null), findAll: jest.fn(async () => []) }

  /** The two ways a character comes in: a new seat, and a seat that was removed. */
  const arrivals: Array<[string, () => { chat: object; repos: object }]> = [
    ['new', () => {
      handleAddParticipant.mockResolvedValue({ chat: room([joiner('active')]) } as never)
      return { chat: room(), repos: { characters, connections } }
    }],
    ['returning', () => ({
      chat: room([joiner('removed')]),
      repos: { characters, connections, chats: { updateParticipant: jest.fn(async () => room([joiner('active')])) } },
    })],
  ]

  let order: string[]
  beforeEach(() => {
    jest.clearAllMocks()
    wearing.clear()
    order = []
    // The disguise is on once the seat has arrived.
    seatArrival.mockImplementation(async () => { order.push('arrival'); wearing.set(partC, 'The Magpie'); return undefined })
    postHostRoomConvertedAnnouncement.mockImplementation(async () => { order.push('notice'); return null })
  })

  it('when the operator speaks as a disguised character', async () => {
    wearing.set(partA, 'The Magpie')
    const repos = { chats: { addImpersonation: jest.fn(async (_chat: string, _seat: string, saved: { convertRoom: unknown }) => { saves(saved.convertRoom); return room() }) } }
    const res = await handleImpersonate(makeRequest({ participantId: partA, convertToSalon: true }), chatId, room(), { user: { id: 'u1' }, repos })
    expect(postHostRoomConvertedAnnouncement).toHaveBeenCalledWith({ chatId, characterNames: ['The Magpie'] })
    // The answer is the operator's own, who knows who it is.
    expect((await res.json()).characterName).toBe('Echo')
  })

  it('when a disguised character is handed to the operator', async () => {
    wearing.set(partA, 'The Magpie')
    handleParticipantUpdate.mockResolvedValue({ chat: room() } as never)
    const repos = { chats: { findById: jest.fn(async () => room()) } }
    await handleUpdateParticipantAction(makeRequest({ participantId: partA, controlledBy: 'user', convertToSalon: true }), chatId, { user: { id: 'u1' }, repos })
    expect(postHostRoomConvertedAnnouncement).toHaveBeenCalledWith({ chatId, characterNames: ['The Magpie'] })
  })

  it.each(arrivals)('when the disguise comes with the arrival of a %s seat', async (_way, enter) => {
    const { chat, repos } = enter()
    expect((await add(chat, repos)).ok).toBe(true)
    expect(order).toEqual(['arrival', 'notice'])
    expect(postHostRoomConvertedAnnouncement).toHaveBeenCalledWith({ chatId, characterNames: ['The Magpie'] })
  })

  it.each(arrivals)('when the arrival of a %s seat is narrated', async (_way, enter) => {
    const { chat, repos } = enter()
    await (await add(chat, repos, { narrate: true })).text()
    expect(order).toEqual(['arrival', 'notice'])
    expect(postHostRoomConvertedAnnouncement).toHaveBeenCalledWith({ chatId, characterNames: ['The Magpie'] })
  })

  it.each(arrivals)('and is posted once when the arrival of a %s seat fails', async (_way, enter) => {
    const { chat, repos } = enter()
    seatArrival.mockRejectedValue(new Error('the wardrobe is locked') as never)
    await expect(add(chat, repos)).rejects.toThrow('the wardrobe is locked')
    expect(postHostRoomConvertedAnnouncement).toHaveBeenCalledTimes(1)
  })

  it.each(arrivals)('and a room is not converted for an archived character (a %s seat)', async (_way, enter) => {
    const { chat, repos } = enter()
    characters.findById.mockResolvedValueOnce({ id: newcomer, name: 'Echo', controlledBy: 'llm', archivedAt: '2026-01-01T00:00:00.000Z' } as never)
    const res = await add(chat, repos)
    expect(res.status).toBe(409)
    expect(settleConvertedRoom).not.toHaveBeenCalled()
    expect(seatArrival).not.toHaveBeenCalled()
  })
})
