import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockPostHostMergeFromAnnouncement = jest.fn()
const mockPostHostMergeToAnnouncement = jest.fn()
const mockSeatArrival = jest.fn()
const mockPrepareArrival = jest.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ row: null, ledger: 'as the seat is saved with it', sourceChat: null }))
const mockWhatKeepsRoomBusy = jest.fn<(...args: unknown[]) => Promise<'running' | 'finishing' | null>>(async () => null)

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('@/lib/chat/room-busy', () => ({
  ROOM_FINISHING_MESSAGE: 'The room is still finishing a turn. Try again in a moment.',
  whatKeepsRoomBusy: (...args: unknown[]) => mockWhatKeepsRoomBusy(...(args as [])),
}))

jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostMergeFromAnnouncement: (...args: unknown[]) => mockPostHostMergeFromAnnouncement(...args),
  postHostMergeToAnnouncement: (...args: unknown[]) => mockPostHostMergeToAnnouncement(...args),
}))

// The one arrival (dressing, packing, the welcome, the whisper, the avatar)
// is tested on its own in __tests__/unit/lib/chat/opening/arrival.test.ts.
jest.mock('@/lib/chat/opening/arrival', () => ({
  prepareArrival: (...args: unknown[]) => mockPrepareArrival(...(args as [])),
  saveArrivingSeat: (_chatId: unknown, _prepared: unknown, save: () => unknown) => save(),
  seatArrival: (...args: unknown[]) => mockSeatArrival(...args),
}))

const { applyChatMerge } = require('@/lib/chat/apply-chat-merge') as {
  applyChatMerge: typeof import('@/lib/chat/apply-chat-merge').applyChatMerge
}

const SOURCE_ID = 'source-chat'
const TARGET_ID = 'target-chat'

function buildRepos() {
  const targetChat: any = {
    id: TARGET_ID,
    title: 'Target Tale',
    scenarioText: null,
    contextSummary: 'Target summary',
    tags: [],
    participants: [
      { id: 'tp-dup', type: 'CHARACTER', characterId: 'char-dup', controlledBy: 'llm', status: 'active' },
      { id: 'tp-user', type: 'CHARACTER', characterId: 'char-target-user', controlledBy: 'user', status: 'active' },
    ],
  }

  const sourceChat: any = {
    id: SOURCE_ID,
    title: 'Source Tale',
    contextSummary: 'They fought a dragon.',
    participants: [
      { id: 'sp-user', type: 'CHARACTER', characterId: 'char-user', controlledBy: 'user', status: 'active', connectionProfileId: null },
      { id: 'sp-llm', type: 'CHARACTER', characterId: 'char-llm', controlledBy: 'llm', status: 'active', connectionProfileId: 'prof-1' },
      { id: 'sp-dup', type: 'CHARACTER', characterId: 'char-dup', controlledBy: 'llm', status: 'active', connectionProfileId: 'prof-1' },
      { id: 'sp-removed', type: 'CHARACTER', characterId: 'char-removed', controlledBy: 'llm', status: 'removed', connectionProfileId: 'prof-1' },
    ],
  }

  const addParticipant = jest.fn(async (_chatId: string, participant: any) => {
    const newP = { ...participant, id: `np-${participant.characterId}` }
    targetChat.participants = [...targetChat.participants, newP]
    return { ...targetChat }
  })

  const repos: any = {
    chats: {
      findById: jest.fn(async (id: string) => {
        if (id === SOURCE_ID) return sourceChat
        if (id === TARGET_ID) return targetChat
        return null
      }),
      addParticipant,
      update: jest.fn(async () => targetChat),
    },
    characters: {
      findById: jest.fn(async (id: string) => ({ id, name: `Name-${id}`, tags: [] })),
    },
    connections: {
      findById: jest.fn(async (id: string) => (id === 'prof-1' ? { id: 'prof-1' } : null)),
      findDefault: jest.fn(async () => ({ id: 'prof-default' })),
    },
  }

  return { repos, sourceChat, targetChat, addParticipant }
}

describe('applyChatMerge', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockPostHostMergeFromAnnouncement.mockResolvedValue({ id: 'recap' })
    mockPostHostMergeToAnnouncement.mockResolvedValue({ id: 'backlink' })
    mockSeatArrival.mockResolvedValue(undefined)
    mockWhatKeepsRoomBusy.mockResolvedValue(null)
  })

  it('merges missing characters, excludes already-present, converts user-controlled to LLM', async () => {
    const { repos, addParticipant } = buildRepos()

    const result = await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      repos,
    })

    // char-dup already present, char-removed dropped → only user + llm come in.
    expect(result.mergedCharacterIds).toEqual(['char-user', 'char-llm'])
    expect(result.skippedAlreadyPresentCharacterIds).toEqual(['char-dup'])

    // Both added as LLM-controlled; source user-controlled char is converted.
    expect(addParticipant).toHaveBeenCalledTimes(2)
    for (const call of addParticipant.mock.calls) {
      expect((call[1] as any).controlledBy).toBe('llm')
    }

    // Connection profile: source 'prof-1' kept; null → user default fallback.
    const byChar = new Map(addParticipant.mock.calls.map((c) => [(c[1] as any).characterId, (c[1] as any).connectionProfileId]))
    expect(byChar.get('char-user')).toBe('prof-default')
    expect(byChar.get('char-llm')).toBe('prof-1')

    // One arrival (Host welcome and all) per merged character.
    expect(mockSeatArrival).toHaveBeenCalledTimes(2)
  })

  it('brings each merged character in through the one arrival, from the merged chat', async () => {
    const { repos } = buildRepos()

    await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      repos,
    })

    // No outfit chosen: the arrival's default rule decides (previous_chat when
    // the merged chat has one on file for them).
    expect(mockSeatArrival).toHaveBeenCalledTimes(2)
    for (const call of mockSeatArrival.mock.calls) {
      expect(call[1]).toBe(TARGET_ID)
      expect(call[2]).toMatchObject({ outfitSelection: undefined, redress: true })
      expect(call[3]).toMatchObject({ source: 'merge', sourceChatId: SOURCE_ID, userId: 'user-1' })
    }
  })

  it('gates the merge to the operator allowlist (includeCharacterIds)', async () => {
    const { repos, addParticipant } = buildRepos()

    const result = await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      includeCharacterIds: ['char-llm'], // exclude the eligible char-user
      repos,
    })

    expect(result.mergedCharacterIds).toEqual(['char-llm'])
    expect(addParticipant).toHaveBeenCalledTimes(1)
    expect((addParticipant.mock.calls[0][1] as any).characterId).toBe('char-llm')
    // Already-present tracking is unaffected by the gate.
    expect(result.skippedAlreadyPresentCharacterIds).toEqual(['char-dup'])
  })

  it('treats an empty allowlist as "no gate" (every eligible merges)', async () => {
    const { repos } = buildRepos()

    const result = await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      includeCharacterIds: [],
      repos,
    })

    expect(result.mergedCharacterIds).toEqual(['char-user', 'char-llm'])
  })

  it('leaves an archived character out, and says so', async () => {
    const { repos, sourceChat, addParticipant } = buildRepos()
    // Archiving parks the seat at "absent".
    sourceChat.participants.find((p: any) => p.id === 'sp-llm').status = 'absent'
    repos.characters.findById.mockImplementation(async (id: string) => ({
      id, name: `Name-${id}`, tags: [], archivedAt: id === 'char-llm' ? '2026-01-01T00:00:00.000Z' : null,
    }))

    const result = await applyChatMerge({ targetChatId: TARGET_ID, sourceChatId: SOURCE_ID, userId: 'user-1', repos })

    expect(result.mergedCharacterIds).toEqual(['char-user'])
    expect(result).toHaveProperty('skippedArchivedCharacterIds', ['char-llm'])
    expect(addParticipant.mock.calls.map((c) => (c[1] as any).characterId)).toEqual(['char-user'])
    expect(mockSeatArrival).toHaveBeenCalledTimes(1)
  })

  it('still brings in a character who has only stepped away', async () => {
    const { repos, sourceChat } = buildRepos()
    sourceChat.participants.find((p: any) => p.id === 'sp-llm').status = 'absent'
    const result = await applyChatMerge({ targetChatId: TARGET_ID, sourceChatId: SOURCE_ID, userId: 'user-1', repos })
    expect(result.mergedCharacterIds).toEqual(['char-user', 'char-llm'])
  })

  it('honours explicit per-character outfit selections', async () => {
    const { repos } = buildRepos()

    await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      outfitSelections: [{ characterId: 'char-llm', mode: 'none' }],
      repos,
    })

    const llmCall = mockSeatArrival.mock.calls.find((c) => (c[2] as any).characterId === 'char-llm')
    expect((llmCall![2] as any).outfitSelection).toEqual({ characterId: 'char-llm', mode: 'none' })
  })

  it('posts the recap in the target and a back-link in the source', async () => {
    const { repos } = buildRepos()

    const result = await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      repos,
    })

    expect(mockPostHostMergeFromAnnouncement).toHaveBeenCalledTimes(1)
    expect(mockPostHostMergeFromAnnouncement).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: TARGET_ID,
        sourceChatId: SOURCE_ID,
        summaryText: 'They fought a dragon.',
      }),
    )
    expect(mockPostHostMergeToAnnouncement).toHaveBeenCalledTimes(1)
    expect(mockPostHostMergeToAnnouncement).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: SOURCE_ID, targetChatId: TARGET_ID }),
    )
    expect(result.postedRecap).toBe(true)
    expect(result.postedSourceBackLink).toBe(true)
  })

  it('does nothing and posts no bubbles when every source character is already present', async () => {
    const { repos, targetChat, addParticipant } = buildRepos()
    // Put every source character into the target.
    targetChat.participants = [
      { id: 'tp-user', type: 'CHARACTER', characterId: 'char-user', controlledBy: 'user', status: 'active' },
      { id: 'tp-llm', type: 'CHARACTER', characterId: 'char-llm', controlledBy: 'llm', status: 'active' },
      { id: 'tp-dup', type: 'CHARACTER', characterId: 'char-dup', controlledBy: 'llm', status: 'active' },
    ]

    const result = await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      repos,
    })

    expect(result.mergedCharacterIds).toEqual([])
    expect(addParticipant).not.toHaveBeenCalled()
    expect(mockPostHostMergeFromAnnouncement).not.toHaveBeenCalled()
    expect(mockPostHostMergeToAnnouncement).not.toHaveBeenCalled()
  })

  it('refuses to merge a chat into itself', async () => {
    const { repos, addParticipant } = buildRepos()

    const result = await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: TARGET_ID,
      userId: 'user-1',
      repos,
    })

    expect(result.mergedCharacterIds).toEqual([])
    expect(addParticipant).not.toHaveBeenCalled()
    expect(mockWhatKeepsRoomBusy).not.toHaveBeenCalled()
  })

  it('merges an autonomous room that is not running, carrying outfits, disguises, recap and back-link', async () => {
    const { repos, sourceChat, addParticipant } = buildRepos()
    sourceChat.chatType = 'autonomous'
    sourceChat.runState = 'paused'
    sourceChat.title = 'Harbour Room'
    sourceChat.contextSummary = 'The two negotiated at the pier.'
    sourceChat.participants = [
      { id: 'sp-llm', type: 'CHARACTER', characterId: 'char-llm', controlledBy: 'llm', status: 'active', connectionProfileId: 'prof-1' },
      { id: 'sp-dup', type: 'CHARACTER', characterId: 'char-dup', controlledBy: 'llm', status: 'active', connectionProfileId: 'prof-1' },
    ]
    const outfitSelections = [{ characterId: 'char-llm', mode: 'previous_chat' as const }]
    const disguiseSelections = [{ characterId: 'char-llm', mode: 'previous_chat' as const }]

    const result = await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      outfitSelections,
      disguiseSelections,
      repos,
    })

    expect(mockWhatKeepsRoomBusy).toHaveBeenCalledWith(SOURCE_ID)
    expect(result.mergedCharacterIds).toEqual(['char-llm'])
    expect(result.skippedAlreadyPresentCharacterIds).toEqual(['char-dup'])
    expect(addParticipant).toHaveBeenCalledTimes(1)
    expect(mockPrepareArrival).toHaveBeenCalledWith(
      repos,
      TARGET_ID,
      expect.objectContaining({
        disguiseSelection: disguiseSelections[0],
      }),
      { source: 'merge', sourceChatId: SOURCE_ID },
    )
    expect(mockSeatArrival).toHaveBeenCalledWith(
      repos,
      TARGET_ID,
      expect.objectContaining({ characterId: 'char-llm', outfitSelection: outfitSelections[0], redress: true }),
      expect.objectContaining({ source: 'merge', sourceChatId: SOURCE_ID, userId: 'user-1' }),
    )
    expect(mockPostHostMergeFromAnnouncement).toHaveBeenCalledWith({
      chatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      sourceTitle: 'Harbour Room',
      summaryText: 'The two negotiated at the pier.',
    })
    expect(mockPostHostMergeToAnnouncement).toHaveBeenCalledWith({
      chatId: SOURCE_ID,
      targetChatId: TARGET_ID,
      targetTitle: 'Target Tale',
    })
    expect(result.postedRecap).toBe(true)
    expect(result.postedSourceBackLink).toBe(true)
  })

  it('posts a recap with null summary when an autonomous room has no summary yet', async () => {
    const { repos, sourceChat } = buildRepos()
    sourceChat.chatType = 'autonomous'
    sourceChat.runState = 'stopped'
    sourceChat.contextSummary = null

    const result = await applyChatMerge({
      targetChatId: TARGET_ID,
      sourceChatId: SOURCE_ID,
      userId: 'user-1',
      repos,
    })

    expect(mockPostHostMergeFromAnnouncement).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: TARGET_ID, sourceChatId: SOURCE_ID, summaryText: null }),
    )
    expect(result.postedRecap).toBe(true)
  })

  it.each([
    ['running' as const, 'RUN_IN_PROGRESS', 'Pause or stop the autonomous room before merging it in.'],
    ['finishing' as const, 'TURN_IN_PROGRESS', 'The room is still finishing a turn. Try again in a moment.'],
  ])('refuses with 409 when the source autonomous room is %s', async (busy, code, message) => {
    mockWhatKeepsRoomBusy.mockResolvedValue(busy)
    const { repos, addParticipant } = buildRepos()

    await expect(
      applyChatMerge({
        targetChatId: TARGET_ID,
        sourceChatId: SOURCE_ID,
        userId: 'user-1',
        repos,
      }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      message,
      refusal: { status: 409, code },
    })

    expect(repos.chats.findById).not.toHaveBeenCalled()
    expect(addParticipant).not.toHaveBeenCalled()
    expect(mockPostHostMergeFromAnnouncement).not.toHaveBeenCalled()
    expect(mockPostHostMergeToAnnouncement).not.toHaveBeenCalled()
  })
})
