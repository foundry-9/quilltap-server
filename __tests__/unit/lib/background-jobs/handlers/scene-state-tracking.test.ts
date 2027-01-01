import { handleSceneStateTracking } from '@/lib/background-jobs/handlers/scene-state-tracking'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings } from '@/lib/instance-settings'
import { getCheapLLMProvider, resolveUncensoredCheapLLMSelection } from '@/lib/llm/cheap-llm'
import { updateSceneState, extractRoomConversation } from '@/lib/memory/cheap-llm-tasks'
import { createSystemEvent } from '@/lib/services/system-events.service'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { classifyContent } from '@/lib/services/dangerous-content/gatekeeper.service'
import { hashEquippedSlots } from '@/lib/wardrobe/outfit-hash'

jest.mock('@/lib/wardrobe/resolve-equipped', () => ({
  resolveEquippedOutfitForCharacter: jest.fn().mockResolvedValue({
    outfitValues: { top: [], bottom: [], footwear: [], accessories: [], hair: [] },
    leafItemsBySlot: { top: [], bottom: [], footwear: [], accessories: [], hair: [] },
    itemsById: new Map(),
  }),
  // What the real pipeline renders for the empty outfit mocked above.
  describeEquippedOutfitTitleOnly: jest.fn().mockResolvedValue('- completely naked and unadorned\n'),
}))

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

jest.mock('@/lib/llm/cheap-llm', () => ({
  getCheapLLMProvider: jest.fn(),
  resolveUncensoredCheapLLMSelection: jest.fn(),
  selectionFromProfile: jest.requireActual('@/lib/llm/cheap-llm').selectionFromProfile,
}))

jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  updateSceneState: jest.fn(),
  extractRoomConversation: jest.fn().mockReturnValue([]),
  // The real predicate: the handler must only fail the job for a *timeout*,
  // and these suites' failures are ordinary ones (bug 107).
  throwIfLostToTimeout: jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution').throwIfLostToTimeout,
}))

jest.mock('@/lib/services/system-events.service', () => ({
  createSystemEvent: jest.fn().mockResolvedValue(null),
}))

jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(),
}))

/** A hand-built policy (chat.types is mocked here, so the real resolver cannot run). */
function policy(overrides: Record<string, unknown> = {}) {
  return {
    onDuty: true,
    state: 'moderated',
    failoverAllowed: true,
    routeDirect: false,
    preScreen: {
      enabled: false,
      threshold: 0.7,
      scanTextChat: false,
      scanImagePrompts: false,
      scanImageGeneration: false,
      customClassificationPrompt: null,
    },
    summaryClassification: false,
    autoSwitchAfterRefusals: 2,
    desk: { textProfileId: null, imageProfileId: null, visionProfileId: null, imagePromptProfileId: null },
    display: { mode: 'SHOW', showWarningBadges: true },
    newChatsStartAs: 'moderated',
    source: 'default',
    ...overrides,
  }
}

jest.mock('@/lib/services/dangerous-content/gatekeeper.service', () => ({
  classifyContent: jest
    .fn()
    .mockResolvedValue({ verdict: 'clear', score: 0, categories: [], source: 'llm' }),
}))

jest.mock('@/lib/schemas/chat.types', () => ({
  SceneStateSchema: { safeParse: jest.fn().mockReturnValue({ success: false }) },
  isParticipantPresent: (status: string) => status === 'active' || status === 'silent',
  canReceiveWhisper: (status: string) => status === 'active' || status === 'silent',
}))

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockGetCheapLLMProvider = getCheapLLMProvider as jest.MockedFunction<typeof getCheapLLMProvider>
const mockResolveUncensoredCheapLLMSelection = resolveUncensoredCheapLLMSelection as jest.MockedFunction<typeof resolveUncensoredCheapLLMSelection>

// The resolver is typed to always return a selection; this test deliberately has it return null.
const NO_UNCENSORED_SELECTION = null as unknown as ReturnType<typeof resolveUncensoredCheapLLMSelection>
const mockUpdateSceneState = updateSceneState as jest.MockedFunction<typeof updateSceneState>
const mockExtractRoomConversation = extractRoomConversation as jest.MockedFunction<typeof extractRoomConversation>
const mockCreateSystemEvent = createSystemEvent as jest.MockedFunction<typeof createSystemEvent>
const mockResolveConciergeSettings = resolveConciergeSettings as jest.MockedFunction<typeof resolveConciergeSettings>
const mockClassifyContent = classifyContent as jest.MockedFunction<typeof classifyContent>

const buildJob = (overrides: Record<string, unknown> = {}) => ({
  id: 'job-1',
  type: 'SCENE_STATE_TRACKING' as const,
  status: 'PROCESSING' as const,
  payload: {
    chatId: 'chat-1',
    characterIds: ['char-1'],
    connectionProfileId: 'profile-1',
    ...overrides,
  },
  priority: -1,
  attempts: 0,
  maxAttempts: 3,
  lastError: null,
  scheduledAt: new Date().toISOString(),
  startedAt: new Date().toISOString(),
  completedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
})

const createMockRepos = () => ({
  disguiseTimeline: { findByChatId: async () => [] },
  chats: {
    findById: jest.fn().mockResolvedValue({
      id: 'chat-1',
      userId: 'user-1',
      messageCount: 10,
      sceneState: null,
      isDangerousChat: false,
      participants: [
        {
          id: 'p1',
          characterId: 'char-1',
          controlledBy: 'llm',
          isActive: true,
          status: 'active',

        },
      ],
      contextSummary: null,
    }),
    getMessages: jest.fn().mockResolvedValue([]),
    getEquippedOutfitForCharacter: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue(undefined),
  },
  characters: {
    findById: jest.fn().mockResolvedValue({
      id: 'char-1',
      name: 'Alice',
      description: 'Test',
      scenario: 'Garden',
      physicalDescriptions: [],
      clothingRecords: [],
    }),
  },
  connections: {
    findById: jest.fn().mockResolvedValue({
      id: 'profile-1',
      provider: 'OPENAI',
      modelName: 'gpt-4o-mini',
      apiKeyId: 'key-1',
    }),
    findAll: jest.fn().mockResolvedValue([
      { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4o-mini' },
    ]),
  },
})

describe('handleSceneStateTracking', () => {
  let repos: ReturnType<typeof createMockRepos>

  const cheapLLMSelection = {
    provider: 'OPENAI',
    modelName: 'gpt-4o-mini',
    connectionProfileId: 'profile-1',
    isLocal: false,
  }

  const twoMessages = [
    { role: 'USER', content: 'Hello' },
    { role: 'ASSISTANT', content: 'Hi!' },
  ]

  const successResult = {
    success: true as const,
    result: { location: 'Garden', time: 'afternoon' },
    usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
  }

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getInstanceSettings).mockResolvedValue({
      cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true },
    } as never)
    repos = createMockRepos()
    mockGetRepositories.mockReturnValue(repos as any)
    mockGetCheapLLMProvider.mockReturnValue(cheapLLMSelection as any)
    mockResolveUncensoredCheapLLMSelection.mockReturnValue(NO_UNCENSORED_SELECTION)
    mockExtractRoomConversation.mockReturnValue(twoMessages as any)
    mockUpdateSceneState.mockResolvedValue(successResult as any)
    mockResolveConciergeSettings.mockReturnValue(policy() as any)
    mockClassifyContent.mockResolvedValue({ verdict: 'clear', score: 0, categories: [], source: 'llm' } as any)
  })

  // ─── 1: Skips when chat not found ───────────────────────────────────────────

  it('skips when chat not found', async () => {
    repos.chats.findById.mockResolvedValue(null)
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(mockUpdateSceneState).not.toHaveBeenCalled()
    expect(repos.chats.update).not.toHaveBeenCalled()
  })

  // ─── 2: Calls updateSceneState on happy path ────────────────────────────────

  it('calls updateSceneState on the happy path', async () => {
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(mockUpdateSceneState).toHaveBeenCalledTimes(1)
    const [sceneStateInput, selection, userId, chatId] = mockUpdateSceneState.mock.calls[0]
    expect(chatId).toBe('chat-1')
    expect(userId).toBe(SINGLE_USER_ID)
    expect(selection).toMatchObject({ provider: 'OPENAI', modelName: 'gpt-4o-mini' })
    expect(sceneStateInput).toMatchObject({
      characters: expect.arrayContaining([
        expect.objectContaining({ characterId: 'char-1', characterName: 'Alice' }),
      ]),
      recentMessages: twoMessages,
      messageCount: 10,
    })
  })

  // ─── 3: Persists scene state via repos.chats.update ─────────────────────────

  it('persists scene state to the chat record', async () => {
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(repos.chats.update).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({
        sceneState: expect.objectContaining({
          location: 'Garden',
          time: 'afternoon',
          updatedAt: expect.any(String),
          updatedAtMessageCount: 10,
        }),
      })
    )
  })

  // ─── 3b: Clothing hash-cache reuse / re-summarize ───────────────────────────

  it('reuses the cached clothing summary when the equipped-outfit hash is unchanged', async () => {
    const slots = { top: ['t1'], bottom: [], footwear: [], accessories: [], hair: [] }
    const matchingHash = hashEquippedSlots(slots)

    // Previous scene state holds a cached clothing line + the hash it came from.
    repos.chats.findById.mockResolvedValue({
      id: 'chat-1',
      userId: 'user-1',
      messageCount: 10,
      isDangerousChat: false,
      participants: [{ id: 'p1', characterId: 'char-1', controlledBy: 'llm', isActive: true, status: 'active' }],
      contextSummary: null,
      sceneState: {
        location: 'Garden',
        updatedAtMessageCount: 0,
        characters: [{ characterId: 'char-1', characterName: 'Alice', clothing: 'an old gown', clothingHash: matchingHash }],
      },
    } as any)
    repos.chats.getEquippedOutfitForCharacter.mockResolvedValue(slots as any)

    const sceneTypesMock = jest.requireMock('@/lib/schemas/chat.types') as { SceneStateSchema: { safeParse: jest.Mock } }
    sceneTypesMock.SceneStateSchema.safeParse.mockReturnValueOnce({ success: true, data: { updatedAtMessageCount: 0 } })

    // LLM proposes a different (fresh) clothing line.
    mockUpdateSceneState.mockResolvedValue({
      success: true,
      result: { location: 'Garden', characters: [{ characterId: 'char-1', characterName: 'Alice', clothing: 'a red dress' }] },
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    } as any)

    await handleSceneStateTracking(buildJob() as any)

    const persisted = repos.chats.update.mock.calls[0][1].sceneState as any
    const alice = persisted.characters.find((c: any) => c.characterId === 'char-1')
    expect(alice.clothing).toBe('an old gown') // cached summary reused, not the LLM's fresh line
    expect(alice.clothingHash).toBe(matchingHash)
  })

  it('reads on from the last pass, however many replaced versions the count then held', async () => {
    const line = (id: string, more: object = {}) => ({ type: 'message', id, role: 'ASSISTANT', content: id, participantId: 'p1', createdAt: '2026-01-01T10:00:00.000Z', ...more })
    // Four rejected versions of one reply: the chat's count was 7 at the last pass, over three lines.
    const versions = [0, 1, 2, 3, 4].map((n) => line(`v${n}`, { swipeGroupId: 'g', swipeIndex: n }))
    const events = [line('first'), ...versions, line('third'), line('new-1'), line('new-2')]
    repos.chats.getMessages.mockResolvedValue(events)
    const chat = await repos.chats.findById('chat-1')
    repos.chats.findById.mockResolvedValue({ ...chat, messageCount: 9, sceneState: { location: 'Garden', characters: [] } } as any)
    const sceneTypesMock = jest.requireMock('@/lib/schemas/chat.types') as { SceneStateSchema: { safeParse: jest.Mock } }
    sceneTypesMock.SceneStateSchema.safeParse.mockReturnValueOnce({ success: true, data: { updatedAtMessageCount: 7 } })

    await handleSceneStateTracking(buildJob() as any)

    const read = mockExtractRoomConversation.mock.calls.at(-1)![0] as Array<{ id: string }>
    expect(read.map((m) => m.id)).toEqual(['v4', 'third', 'new-1', 'new-2'])
  })

  it('takes the LLM clothing line and records a new hash when the wardrobe changed', async () => {
    const cachedSlots = { top: ['t1'], bottom: [], footwear: [], accessories: [], hair: [] }
    const liveSlots = { top: ['t1', 't2'], bottom: [], footwear: [], accessories: [], hair: [] }
    const cachedHash = hashEquippedSlots(cachedSlots)
    const liveHash = hashEquippedSlots(liveSlots)

    repos.chats.findById.mockResolvedValue({
      id: 'chat-1',
      userId: 'user-1',
      messageCount: 10,
      isDangerousChat: false,
      participants: [{ id: 'p1', characterId: 'char-1', controlledBy: 'llm', isActive: true, status: 'active' }],
      contextSummary: null,
      sceneState: {
        location: 'Garden',
        updatedAtMessageCount: 0,
        characters: [{ characterId: 'char-1', characterName: 'Alice', clothing: 'an old gown', clothingHash: cachedHash }],
      },
    } as any)
    repos.chats.getEquippedOutfitForCharacter.mockResolvedValue(liveSlots as any)

    const sceneTypesMock = jest.requireMock('@/lib/schemas/chat.types') as { SceneStateSchema: { safeParse: jest.Mock } }
    sceneTypesMock.SceneStateSchema.safeParse.mockReturnValueOnce({ success: true, data: { updatedAtMessageCount: 0 } })

    mockUpdateSceneState.mockResolvedValue({
      success: true,
      result: { location: 'Garden', characters: [{ characterId: 'char-1', characterName: 'Alice', clothing: 'a red dress' }] },
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    } as any)

    await handleSceneStateTracking(buildJob() as any)

    const persisted = repos.chats.update.mock.calls[0][1].sceneState as any
    const alice = persisted.characters.find((c: any) => c.characterId === 'char-1')
    expect(alice.clothing).toBe('a red dress') // wardrobe changed → fresh LLM line kept
    expect(alice.clothingHash).toBe(liveHash)
    expect(alice.clothingHash).not.toBe(cachedHash)
  })

  // ─── 4: Creates system event when usage present ─────────────────────────────

  it('creates a system event when usage is present', async () => {
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(mockCreateSystemEvent).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({
        systemEventType: 'SCENE_STATE_TRACKING',
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
        provider: 'OPENAI',
        modelName: 'gpt-4o-mini',
      })
    )
  })

  // ─── 5: Does not create system event when no usage ──────────────────────────

  it('does not create a system event when usage is absent', async () => {
    mockUpdateSceneState.mockResolvedValue({
      success: true,
      result: { location: 'Garden', time: 'afternoon' },
    } as any)
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(mockCreateSystemEvent).not.toHaveBeenCalled()
  })

  // ─── 6: Skips when no messages ──────────────────────────────────────────────

  it('skips when extractRoomConversation returns no messages', async () => {
    mockExtractRoomConversation.mockReturnValue([])
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(mockUpdateSceneState).not.toHaveBeenCalled()
  })

  // ─── 7: Handles updateSceneState failure ────────────────────────────────────

  it('skips persisting when updateSceneState returns success=false', async () => {
    mockUpdateSceneState.mockResolvedValue({
      success: false,
      error: 'LLM refused',
    } as any)
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(repos.chats.update).not.toHaveBeenCalled()
  })

  it('fails the job when the pass was lost to a timeout rather than refused', async () => {
    // Bug 107: returning here marked the job COMPLETED over a scene state that
    // was never derived. Throwing hands it to `markFailed` — backed-off retry,
    // then DEAD with the reason — which is the only way the loss is visible.
    mockUpdateSceneState.mockResolvedValue({
      success: false,
      error: 'Request timed out.',
      timedOut: true,
    } as any)

    await expect(handleSceneStateTracking(buildJob() as any)).rejects.toThrow(/scene-state-tracking/)
    expect(repos.chats.update).not.toHaveBeenCalled()
  })

  // ─── 8: Skips when connection profile not found and no available profiles ────

  it('skips when connection profile not found and no available profiles', async () => {
    repos.connections.findById.mockResolvedValue(null)
    repos.connections.findAll.mockResolvedValue([])
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(mockUpdateSceneState).not.toHaveBeenCalled()
  })

  // ─── 9: Falls back to available profile when connection profile not found ────

  it('falls back to the default profile, not the first, when the specified profile is not found', async () => {
    repos.connections.findById.mockResolvedValue(null)
    repos.connections.findAll.mockResolvedValue([
      { id: 'profile-first', provider: 'OPENAI', modelName: 'gpt-4o-mini' },
      { id: 'profile-fallback', isDefault: true, provider: 'ANTHROPIC', modelName: 'claude-3-haiku-20240307' },
    ])
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    // The handler should continue and call getCheapLLMProvider with the fallback profile
    expect(mockGetCheapLLMProvider).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'profile-fallback' }),
      expect.any(Object),
      expect.any(Array)
    )
    expect(mockUpdateSceneState).toHaveBeenCalled()
  })

  // ─── 10: Detects refusal and retries with uncensored ────────────────────────

  it('retries with uncensored provider when result location is "Unknown"', async () => {
    // Set up an image-prompt crafter at the Concierge's uncensored desk
    mockResolveConciergeSettings.mockReturnValue(policy({
      desk: { textProfileId: null, imageProfileId: null, visionProfileId: null, imagePromptProfileId: 'profile-uncensored' },
    }) as any)
    repos.connections.findAll.mockResolvedValue([
      { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4o-mini' },
      { id: 'profile-uncensored', provider: 'OLLAMA', modelName: 'llama3', baseUrl: 'http://localhost:11434' },
    ])

    // First call looks like a refusal
    mockUpdateSceneState
      .mockResolvedValueOnce({
        success: true,
        result: { location: 'Unknown' },
        usage: { promptTokens: 80, completionTokens: 30, totalTokens: 110 },
      } as any)
      // Retry succeeds
      .mockResolvedValueOnce({
        success: true,
        result: { location: 'Throne Room', time: 'night' },
        usage: { promptTokens: 90, completionTokens: 40, totalTokens: 130 },
      } as any)

    const job = buildJob()

    await handleSceneStateTracking(job as any)

    // Should have called updateSceneState twice
    expect(mockUpdateSceneState).toHaveBeenCalledTimes(2)
    // Second call should use the uncensored selection
    const secondCallSelection = mockUpdateSceneState.mock.calls[1][1] as any
    expect(secondCallSelection).toMatchObject({ connectionProfileId: 'profile-uncensored' })
    // Final persisted state should be from the retry
    expect(repos.chats.update).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({
        sceneState: expect.objectContaining({ location: 'Throne Room' }),
      })
    )
  })

  // ─── 11: Does not retry when no uncensored selection available ───────────────

  it('does not retry when no uncensored provider is available', async () => {
    // No desk imagePromptProfileId → uncensoredLLMSelection stays null
    jest.mocked(getInstanceSettings).mockResolvedValue({
      cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true },
    } as never)

    mockUpdateSceneState.mockResolvedValue({
      success: true,
      result: { location: 'Unknown' },
      usage: { promptTokens: 80, completionTokens: 30, totalTokens: 110 },
    } as any)

    const job = buildJob()

    await handleSceneStateTracking(job as any)

    // No retry without an uncensored provider
    expect(mockUpdateSceneState).toHaveBeenCalledTimes(1)
    // Still persists whatever we got
    expect(repos.chats.update).toHaveBeenCalled()
  })

  // ─── Additional: uses getCheapLLMProvider with correct args ─────────────────

  it('calls getCheapLLMProvider with the connection profile, config and available profiles', async () => {
    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(mockGetCheapLLMProvider).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'profile-1' }),
      expect.objectContaining({ strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true }),
      expect.any(Array)
    )
  })

  // ─── Additional: uses resolveUncensoredCheapLLMSelection for Unmoderated chats

  it('calls resolveUncensoredCheapLLMSelection for Unmoderated chats', async () => {
    repos.chats.findById.mockResolvedValue({
      id: 'chat-1',
      userId: 'user-1',
      messageCount: 5,
      sceneState: null,
      conciergeMode: 'unmoderated',
      participants: [{ id: 'p1', characterId: 'char-1', controlledBy: 'llm', isActive: true, status: 'active' }],
      contextSummary: null,
    })
    // Must return a valid selection so cheapLLMSelection stays non-null after the call
    const uncensoredSelection = { provider: 'OLLAMA', modelName: 'llama3', connectionProfileId: 'profile-uncensored', isLocal: true }
    mockResolveUncensoredCheapLLMSelection.mockReturnValue(uncensoredSelection as any)

    const job = buildJob()

    await handleSceneStateTracking(job as any)

    expect(mockResolveUncensoredCheapLLMSelection).toHaveBeenCalledWith(
      cheapLLMSelection,
      true,
      expect.objectContaining({ source: 'default' }),
      expect.any(Array)
    )
  })

  // ─── Additional: loads characters for all characterIds ───────────────────────

  it('loads all characters listed in characterIds', async () => {
    const job = buildJob({ characterIds: ['char-1', 'char-2'], connectionProfileId: 'profile-1' })
    // Both characters must have active participants in the chat for them to appear in scene state
    repos.chats.findById.mockResolvedValue({
      id: 'chat-1',
      userId: 'user-1',
      messageCount: 10,
      sceneState: null,
      isDangerousChat: false,
      participants: [
        { id: 'p1', characterId: 'char-1', controlledBy: 'llm', isActive: true, status: 'active' },
        { id: 'p2', characterId: 'char-2', controlledBy: 'llm', isActive: true, status: 'active' },
      ],
      contextSummary: null,
    })
    repos.characters.findById
      .mockResolvedValueOnce({ id: 'char-1', name: 'Alice', description: '', scenario: '', physicalDescriptions: [], clothingRecords: [] })
      .mockResolvedValueOnce({ id: 'char-2', name: 'Bob', description: '', scenario: '', physicalDescriptions: [], clothingRecords: [] })

    await handleSceneStateTracking(job as any)

    expect(repos.characters.findById).toHaveBeenCalledWith('char-1')
    expect(repos.characters.findById).toHaveBeenCalledWith('char-2')
    expect(mockUpdateSceneState).toHaveBeenCalledTimes(1)
    const [sceneStateInput] = mockUpdateSceneState.mock.calls[0]
    expect(sceneStateInput.characters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ characterId: 'char-1' }),
        expect.objectContaining({ characterId: 'char-2' }),
      ])
    )
  })

  // ─── The Concierge policy ───────────────────────────────────────────────────

  const withCrafter = (overrides: Record<string, unknown> = {}) => policy({
    desk: { textProfileId: null, imageProfileId: null, visionProfileId: null, imagePromptProfileId: 'profile-uncensored' },
    ...overrides,
  })

  it('pre-classifies only when the pre-screen is on', async () => {
    repos.connections.findAll.mockResolvedValue([
      { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4o-mini' },
      { id: 'profile-uncensored', provider: 'OLLAMA', modelName: 'llama3' },
    ])

    mockResolveConciergeSettings.mockReturnValue(withCrafter() as any)
    await handleSceneStateTracking(buildJob() as any)
    expect(mockClassifyContent).not.toHaveBeenCalled()

    mockResolveConciergeSettings.mockReturnValue(withCrafter({
      preScreen: { ...policy().preScreen, enabled: true, scanTextChat: true },
    }) as any)
    await handleSceneStateTracking(buildJob() as any)
    expect(mockClassifyContent).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ verdict: 'flagged' as const, score: 0.9, categories: [], source: 'llm' as const }, 'OLLAMA'],
    [{ verdict: 'unknown' as const, why: 'failed' as const }, 'OPENAI'],
  ])('reads the scene with the profile the pre-screen leaves it: %j', async (verdict, provider) => {
    mockGetCheapLLMProvider.mockImplementation(profile => ({
      provider: profile.provider, modelName: profile.modelName, connectionProfileId: profile.id, isLocal: false,
    }))
    repos.connections.findAll.mockResolvedValue([
      { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4o-mini' },
      { id: 'profile-uncensored', provider: 'OLLAMA', modelName: 'llama3' },
    ])
    mockResolveConciergeSettings.mockReturnValue(withCrafter({
      preScreen: { ...policy().preScreen, enabled: true, scanTextChat: true },
    }) as any)
    mockClassifyContent.mockResolvedValue(verdict)

    await handleSceneStateTracking(buildJob() as any)

    expect(mockUpdateSceneState.mock.calls[0]).toContainEqual(expect.objectContaining({ provider }))
  })

  it('offers the uncensored fallback only where the policy allows failover', async () => {
    mockResolveConciergeSettings.mockReturnValue(policy({ failoverAllowed: false, source: 'chat-locked' }) as any)
    await handleSceneStateTracking(buildJob() as any)
    expect(mockUpdateSceneState.mock.calls[0][4]).toBeUndefined()

    mockUpdateSceneState.mockClear()
    const allowed = policy()
    mockResolveConciergeSettings.mockReturnValue(allowed as any)
    await handleSceneStateTracking(buildJob() as any)
    expect(mockUpdateSceneState.mock.calls[0][4]).toEqual(
      expect.objectContaining({ conciergePolicy: allowed, availableProfiles: expect.any(Array) }),
    )
  })
})
