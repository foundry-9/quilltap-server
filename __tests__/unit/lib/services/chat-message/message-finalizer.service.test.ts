import {
  finalizeMessageResponse,
  finalizeScriptedOpener,
  saveAssistantMessage,
} from '@/lib/services/chat-message/message-finalizer.service'
import * as memoryTriggers from '@/lib/services/chat-message/memory-trigger.service'
import * as streaming from '@/lib/services/chat-message/streaming.service'
import * as toolExecution from '@/lib/services/chat-message/tool-execution.service'
import * as compressionCache from '@/lib/services/chat-message/compression-cache.service'
import * as costEstimation from '@/lib/services/cost-estimation.service'
import * as rngDetector from '@/lib/services/chat-message/rng-pattern-detector.service'
import * as rngHandler from '@/lib/tools/handlers/rng-handler'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { markMailAlertsDelivered } from '@/lib/post-office/mailbox'
import { runTriggeredCustomTools } from '@/lib/pascal/trigger-runner'
import type { Character } from '@/lib/schemas/types'

// The finalizer reads only a character's id, name and pronouns; build the map
// from those and type it as the real roster.
function characterMap(entries: Array<[string, { id: string; name: string; pronouns: null }]>): Map<string, Character> {
  return new Map(entries) as unknown as Map<string, Character>
}

// Nobody here wears a disguise; the container this suite hands in is not the one the ledger is read from.
jest.mock('@/lib/disguises/ledger-loader', () => ({
  loadDisguiseLedger: async () => jest.requireActual<typeof import('@/lib/disguises/ledger')>('@/lib/disguises/ledger').EMPTY_DISGUISE_LEDGER,
}))
jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn())
jest.mock('@/lib/pascal/trigger-runner', () => ({
  runTriggeredCustomTools: jest.fn().mockResolvedValue([]),
}))

jest.mock('@/lib/post-office/mailbox', () => ({
  markMailAlertsDelivered: jest.fn(),
}))

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

jest.mock('@/lib/llm/message-formatter', () => ({
  normalizeContentBlockFormat: jest.fn((text: string) => text.replace(/^BLOCK:/, '')),
  stripCharacterNamePrefix: jest.fn((text: string) => text.replace(/^Alice:\s*/, '')),
  truncateAtForeignSpeaker: jest.fn((text: string) => ({ text, truncatedAt: null })),
}))

jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  saveToolMessages: jest.fn().mockResolvedValue({ firstToolMessageId: 'tool-1' }),
}))

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  encodeDoneEvent: jest.fn((_encoder: TextEncoder, payload: unknown) => payload),
  safeEnqueue: jest.fn((controller: { enqueue: (data: unknown) => void }, data: unknown) => controller.enqueue(data)),
}))

jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn().mockResolvedValue(undefined),
  triggerContextSummaryCheck: jest.fn().mockResolvedValue(undefined),
  triggerChatDangerClassification: jest.fn().mockResolvedValue(undefined),
}))


jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateMessageCost: jest.fn().mockResolvedValue({ cost: 0.12, source: 'pricing-table' }),
}))

jest.mock('@/lib/services/chat-message/compression-cache.service', () => ({
  triggerAsyncCompression: jest.fn(),
}))

jest.mock('@/lib/services/chat-message/rng-pattern-detector.service', () => ({
  detectAndConvertRngPatterns: jest.fn().mockReturnValue([]),
}))

jest.mock('@/lib/tools/handlers/rng-handler', () => ({
  executeRngTool: jest.fn(),
  formatRngResults: jest.fn((result: { summary?: string }) => result.summary ?? 'rng-result'),
}))

jest.mock('@/lib/chat/turn-manager', () => ({
  calculateTurnStateFromHistory: jest.fn().mockReturnValue({
    lastSpeakerId: 'participant-1',
    queue: [],
    turnsSinceUser: 1,
    participantTurnCounts: new Map(),
  }),
  selectNextSpeaker: jest.fn().mockReturnValue({
    nextSpeakerId: 'participant-2',
    reason: 'round_robin',
    cycleComplete: false,
  }),
  // The room's character map is loaded once per selection; these tests assert on
  // the reported next speaker, so it stands in as "no characters resolved".
  loadRoomCharacters: jest.fn().mockResolvedValue(new Map()),
  isAllLLMChat: jest.fn().mockReturnValue(false),
  isUserDrivenSeat: jest.requireActual('@/lib/chat/turn-manager/utils').isUserDrivenSeat,
  loneCharacterHasAnswered: jest.requireActual('@/lib/chat/turn-manager/utils').loneCharacterHasAnswered,
  isUsersTurn: jest.fn(
    (result: { nextSpeakerId: string | null; reason?: string }) =>
      result.nextSpeakerId === null || result.reason === 'user_turn',
  ),
  // The cycle rotation is resolved before the speaker pick; these tests assert
  // on the reported next speaker, so it stands in as "no rotation on file".
  resolveCycleOrder: jest.fn().mockResolvedValue([]),
}))

const createMockRepos = () => ({
  chats: {
    addMessage: jest.fn().mockResolvedValue(undefined),
    getMessages: jest.fn().mockResolvedValue([
      { type: 'message', role: 'USER', content: 'Hello there' },
      { type: 'message', role: 'ASSISTANT', content: 'Previous reply', participantId: 'participant-1' },
    ]),
    // computeNextSpeakerInfo re-reads the chat row to pick up the freshest
    // `spokenThisCycleParticipantIds`; stub it as empty since the existing
    // tests don't exercise turn-rotation persistence.
    findById: jest.fn().mockResolvedValue({ spokenThisCycleParticipantIds: '[]' }),
    update: jest.fn().mockResolvedValue(undefined),
  },
  // The message as a subject of each picture's link (refactor 4.17 Phase 7).
  docMountLinkMeta: {
    addSubject: jest.fn().mockResolvedValue(true),
  },
  characters: {
    findById: jest.fn().mockResolvedValue({ id: 'char-2', name: 'Bob', pronouns: null }),
  },
})

describe('message-finalizer.service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('saveAssistantMessage persists the assistant message, tool messages, and image links', async () => {
    const repos = createMockRepos()

    const messageId = await saveAssistantMessage(
      repos as any,
      'chat-1',
      { id: 'char-1', name: 'Alice' },
      { id: 'participant-1', status: 'active' },
      'Final response',
      { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      { raw: true },
      'thought-1',
      [{ id: 'img-1', filename: 'img.png', filepath: '/tmp/img.png', mimeType: 'image/png', size: 100 }],
      [{ toolName: 'search', success: true, content: 'Found result' }],
      'assistant-1',
      'OPENAI',
      'gpt-4.1'
    )

    expect(messageId).toBe('assistant-1')
    expect(repos.chats.addMessage).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({
        id: 'assistant-1',
        role: 'ASSISTANT',
        content: 'Final response',
        provider: 'OPENAI',
        modelName: 'gpt-4.1',
      })
    )
    expect(toolExecution.saveToolMessages).toHaveBeenCalled()
    // Filed for the message on its link.
    expect(repos.docMountLinkMeta.addSubject).toHaveBeenCalledWith('img-1', 'assistant-1')
  })

  it('saveAssistantMessage files the message as a subject of each attached picture\'s link (refactor 4.17 Phase 7)', async () => {
    const repos = createMockRepos()

    await saveAssistantMessage(
      repos as any,
      'chat-1',
      { id: 'char-1', name: 'Alice' },
      { id: 'participant-1', status: 'active' },
      'Final response',
      { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      { raw: true },
      'thought-1',
      [
        { id: 'img-1', filename: 'img.png', filepath: '/tmp/img.png', mimeType: 'image/png', size: 100 },
        { id: 'img-2', filename: 'img2.png', filepath: '/tmp/img2.png', mimeType: 'image/png', size: 100 },
      ],
      [],
      'assistant-1',
      'OPENAI',
      'gpt-4.1'
    )

    expect(repos.docMountLinkMeta.addSubject).toHaveBeenCalledTimes(2)
    expect(repos.docMountLinkMeta.addSubject).toHaveBeenCalledWith('img-1', 'assistant-1')
    expect(repos.docMountLinkMeta.addSubject).toHaveBeenCalledWith('img-2', 'assistant-1')
  })

  it('finalizeMessageResponse saves the cleaned response, emits the done event, and triggers background work', async () => {
    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() } as any
    const encoder = new TextEncoder()

    const result = await finalizeMessageResponse({
      repos: repos as any,
      chatId: 'chat-1',
      userId: 'user-1',
      chat: {
        id: 'chat-1',
        participants: [
          { id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
        ],
        isDangerousChat: false,
      } as any,
      character: { id: 'char-1', name: 'Alice', aliases: ['Al'], pronouns: null } as any,
      characterParticipant: { id: 'participant-1', status: 'active' } as any,
      userParticipantId: null,
      isMultiCharacter: false,
      isContinueMode: false,
      generatedImagePaths: [],
      toolMessages: [],
      preGeneratedAssistantMessageId: 'assistant-2',
      connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      controller,
      encoder,
      streaming: {
        fullResponse: 'BLOCK:Alice: Hello from Alice',
        effectiveProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
        effectiveApiKey: 'sk-test',
        usage: { promptTokens: 11, completionTokens: 7, totalTokens: 18 },
        cacheUsage: { cacheCreationInputTokens: 2, cacheReadInputTokens: 3 },
        attachmentResults: { sent: [], failed: [] },
        rawResponse: { provider: 'raw' },
        thoughtSignature: 'thought-1',
        hasStartedStreaming: true,
        routeFailures: [],
        routeVia: 'primary',
      },
      compression: {
        seatConversation: { messages: [{ role: 'user', content: 'What the seat heard' }], scope: '1:all' },
        content: 'Hello there',
        builtContext: { originalSystemPrompt: 'System prompt', informRowIds: [] } as any,
        compressionEnabled: true,
        cheapLLMSelection: { provider: 'OPENAI', modelName: 'gpt-4.1-mini', isLocal: false } as any,
        contextCompressionSettings: {
          enabled: true,
          windowSize: 5,
          compressionTargetTokens: 800,
          systemPromptTargetTokens: 1500,
          projectContextReinjectInterval: 5,
        },
        allProfiles: [],
      },
      triggers: {
        conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
        chatSettings: {
          cheapLLMSettings: { strategy: 'USER_DEFINED' },
          autoDetectRng: false,
        } as any,
        participantCharacters: characterMap([['char-1', { id: 'char-1', name: 'Alice', pronouns: null }]]),
        resolvedIdentity: { name: 'Narrator', description: 'desc', characterId: null },
        userCharacterId: undefined,
      },
    })

    expect(result).toEqual(expect.objectContaining({
      hasContent: true,
      messageId: 'assistant-2',
      isMultiCharacter: false,
    }))
    expect(result.sceneTrackingContext).toBeDefined()
    // Usage is accounted per provider call in logLLMCall, not by the finalizer.
    // The pass is given the seat's own conversation, and what it was read under.
    const compressed = jest.mocked(compressionCache.triggerAsyncCompression).mock.calls[0][0]
    expect(compressed.messages[0]).toEqual({ role: 'user', content: 'What the seat heard' })
    expect(compressed.scope).toBe('1:all')
    // The reply itself is the seat's, so that its name can be found.
    expect(compressed.messages.at(-1)).toMatchObject({ role: 'assistant', participantId: compressed.route.seatId })
    expect(compressed.route.seatId).toBeTruthy()
    expect(compressed.compressionOptions.userName).toBe('Narrator')
    expect(streaming.encodeDoneEvent).toHaveBeenCalled()
    expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      messageId: 'assistant-2',
      provider: 'OPENAI',
      modelName: 'gpt-4.1',
    }))
    // Per-turn extraction fires only when the turn closes (next speaker is the user).
    // The default selectNextSpeaker mock returns participant-2, so isUsersTurn is false
    // and the extraction trigger should NOT fire on this finalize.
    expect(memoryTriggers.triggerTurnMemoryExtraction).not.toHaveBeenCalled()
    expect(memoryTriggers.triggerContextSummaryCheck).toHaveBeenCalled()
    expect(memoryTriggers.triggerChatDangerClassification).toHaveBeenCalled()
  })

  it('finalizeMessageResponse fires per-turn memory extraction only when control returns to the user', async () => {
    const turnManager = jest.requireMock('@/lib/chat/turn-manager') as {
      selectNextSpeaker: jest.Mock
    }
    turnManager.selectNextSpeaker.mockReturnValueOnce({
      nextSpeakerId: null,
      reason: 'user-turn',
      cycleComplete: true,
    })

    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() } as any
    const encoder = new TextEncoder()

    await finalizeMessageResponse({
      repos: repos as any,
      chatId: 'chat-1',
      userId: 'user-1',
      chat: {
        id: 'chat-1',
        participants: [
          { id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
        ],
        isDangerousChat: false,
      } as any,
      character: { id: 'char-1', name: 'Alice', aliases: ['Al'], pronouns: null } as any,
      characterParticipant: { id: 'participant-1', status: 'active' } as any,
      userParticipantId: null,
      isMultiCharacter: false,
      isContinueMode: false,
      generatedImagePaths: [],
      toolMessages: [],
      preGeneratedAssistantMessageId: 'assistant-3',
      connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      controller,
      encoder,
      streaming: {
        fullResponse: 'BLOCK:Alice: closing line',
        effectiveProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
        effectiveApiKey: 'sk-test',
        usage: null,
        cacheUsage: null,
        attachmentResults: null,
        rawResponse: { provider: 'raw' },
        thoughtSignature: undefined,
        hasStartedStreaming: true,
        routeFailures: [],
        routeVia: 'primary',
      },
      compression: {
        seatConversation: { messages: [], scope: '1:all' },
        content: 'hello',
        builtContext: { originalSystemPrompt: 'System prompt', informRowIds: [] } as any,
        compressionEnabled: false,
        cheapLLMSelection: null,
        contextCompressionSettings: {
          enabled: true,
          windowSize: 5,
          compressionTargetTokens: 800,
          systemPromptTargetTokens: 1500,
          projectContextReinjectInterval: 5,
        },
        allProfiles: [],
      },
      triggers: {
        conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
        chatSettings: {
          cheapLLMSettings: { strategy: 'USER_DEFINED' },
          autoDetectRng: false,
        } as any,
        participantCharacters: characterMap([['char-1', { id: 'char-1', name: 'Alice', pronouns: null }]]),
        resolvedIdentity: { name: 'Narrator', description: 'desc', characterId: null },
        userCharacterId: undefined,
      },
    })

    expect(memoryTriggers.triggerTurnMemoryExtraction).toHaveBeenCalled()
  })

  it('finalizeMessageResponse fires per-turn memory extraction when a lone character has answered (#225)', async () => {
    const turnManager = jest.requireMock('@/lib/chat/turn-manager') as {
      selectNextSpeaker: jest.Mock
    }
    // A persona-less one-on-one: the selector names the same character again
    // (`only_character`), but the orchestrator hands the floor back, so the
    // turn closes here.
    turnManager.selectNextSpeaker.mockReturnValueOnce({
      nextSpeakerId: 'participant-1',
      reason: 'only_character',
      cycleComplete: false,
    })

    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() } as any
    const encoder = new TextEncoder()

    await finalizeMessageResponse({
      repos: repos as any,
      chatId: 'chat-1',
      userId: 'user-1',
      chat: {
        id: 'chat-1',
        participants: [
          { id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
        ],
        isDangerousChat: false,
      } as any,
      character: { id: 'char-1', name: 'Alice', aliases: ['Al'], pronouns: null } as any,
      characterParticipant: { id: 'participant-1', status: 'active' } as any,
      userParticipantId: null,
      isMultiCharacter: false,
      isContinueMode: false,
      generatedImagePaths: [],
      toolMessages: [],
      preGeneratedAssistantMessageId: 'assistant-3',
      connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      controller,
      encoder,
      streaming: {
        fullResponse: 'BLOCK:Alice: closing line',
        effectiveProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
        effectiveApiKey: 'sk-test',
        usage: null,
        cacheUsage: null,
        attachmentResults: null,
        rawResponse: { provider: 'raw' },
        thoughtSignature: undefined,
        hasStartedStreaming: true,
        routeFailures: [],
        routeVia: 'primary',
      },
      compression: {
        seatConversation: { messages: [], scope: '1:all' },
        content: 'hello',
        builtContext: { originalSystemPrompt: 'System prompt', informRowIds: [] } as any,
        compressionEnabled: false,
        cheapLLMSelection: null,
        contextCompressionSettings: {
          enabled: true,
          windowSize: 5,
          compressionTargetTokens: 800,
          systemPromptTargetTokens: 1500,
          projectContextReinjectInterval: 5,
        },
        allProfiles: [],
      },
      triggers: {
        conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
        chatSettings: {
          cheapLLMSettings: { strategy: 'USER_DEFINED' },
          autoDetectRng: false,
        } as any,
        participantCharacters: characterMap([['char-1', { id: 'char-1', name: 'Alice', pronouns: null }]]),
        resolvedIdentity: { name: 'Narrator', description: 'desc', characterId: null },
        userCharacterId: undefined,
      },
    })

    expect(memoryTriggers.triggerTurnMemoryExtraction).toHaveBeenCalled()
  })

  it('finalizeMessageResponse fires per-turn memory extraction when the rotation lands on a user-controlled character', async () => {
    // User-controlled CHARACTER participants now sit in the rotation; when
    // picked, selectNextSpeaker returns reason='user_turn' with a non-null
    // participantId (the user character's id). The finalizer must still treat
    // this as a closed turn and enqueue memory extraction — otherwise salon
    // chats with a user character silently lose every memory.
    const turnManager = jest.requireMock('@/lib/chat/turn-manager') as {
      selectNextSpeaker: jest.Mock
    }
    turnManager.selectNextSpeaker.mockReturnValueOnce({
      nextSpeakerId: 'participant-user',
      reason: 'user_turn',
      cycleComplete: false,
    })

    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() } as any
    const encoder = new TextEncoder()

    await finalizeMessageResponse({
      repos: repos as any,
      chatId: 'chat-1',
      userId: 'user-1',
      chat: {
        id: 'chat-1',
        participants: [
          { id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
          { id: 'participant-user', characterId: 'char-user', type: 'CHARACTER', controlledBy: 'user', status: 'active' },
        ],
        isDangerousChat: false,
      } as any,
      character: { id: 'char-1', name: 'Alice', aliases: ['Al'], pronouns: null } as any,
      characterParticipant: { id: 'participant-1', status: 'active' } as any,
      userParticipantId: 'participant-user',
      isMultiCharacter: true,
      isContinueMode: false,
      generatedImagePaths: [],
      toolMessages: [],
      preGeneratedAssistantMessageId: 'assistant-4',
      connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      controller,
      encoder,
      streaming: {
        fullResponse: 'BLOCK:Alice: closing line',
        effectiveProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
        effectiveApiKey: 'sk-test',
        usage: null,
        cacheUsage: null,
        attachmentResults: null,
        rawResponse: { provider: 'raw' },
        thoughtSignature: undefined,
        hasStartedStreaming: true,
        routeFailures: [],
        routeVia: 'primary',
      },
      compression: {
        seatConversation: { messages: [], scope: '1:all' },
        content: 'hello',
        builtContext: { originalSystemPrompt: 'System prompt', informRowIds: [] } as any,
        compressionEnabled: false,
        cheapLLMSelection: null,
        contextCompressionSettings: {
          enabled: true,
          windowSize: 5,
          compressionTargetTokens: 800,
          systemPromptTargetTokens: 1500,
          projectContextReinjectInterval: 5,
        },
        allProfiles: [],
      },
      triggers: {
        conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
        chatSettings: {
          cheapLLMSettings: { strategy: 'USER_DEFINED' },
          autoDetectRng: false,
        } as any,
        participantCharacters: characterMap([
          ['char-1', { id: 'char-1', name: 'Alice', pronouns: null }],
          ['char-user', { id: 'char-user', name: 'User', pronouns: null }],
        ]),
        resolvedIdentity: { name: 'Narrator', description: 'desc', characterId: null },
        userCharacterId: 'char-user',
      },
    })

    expect(memoryTriggers.triggerTurnMemoryExtraction).toHaveBeenCalled()
  })

  it('finalizeMessageResponse fires per-turn memory extraction on every character turn in autonomous chats', async () => {
    // Autonomous rooms have no user → isUsersTurn is permanently false.
    // Without the chatType branch, the autonomous run would never extract
    // memories. selectNextSpeaker returns another character (LLM not user)
    // so isUsersTurn=false, but the autonomous branch should fire anyway.
    const turnManager = jest.requireMock('@/lib/chat/turn-manager') as {
      selectNextSpeaker: jest.Mock
    }
    turnManager.selectNextSpeaker.mockReturnValueOnce({
      nextSpeakerId: 'participant-2',
      reason: 'weighted_selection',
      cycleComplete: false,
    })

    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() } as any
    const encoder = new TextEncoder()

    await finalizeMessageResponse({
      repos: repos as any,
      chatId: 'chat-auto',
      userId: 'user-1',
      chat: {
        id: 'chat-auto',
        chatType: 'autonomous',
        participants: [
          { id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
          { id: 'participant-2', characterId: 'char-2', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
        ],
        isDangerousChat: false,
      } as any,
      character: { id: 'char-1', name: 'Friday', aliases: [], pronouns: null } as any,
      characterParticipant: { id: 'participant-1', status: 'active' } as any,
      userParticipantId: null,
      isMultiCharacter: true,
      isContinueMode: false,
      generatedImagePaths: [],
      toolMessages: [],
      preGeneratedAssistantMessageId: 'assistant-auto',
      connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      controller,
      encoder,
      streaming: {
        fullResponse: 'Friday speaks',
        effectiveProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
        effectiveApiKey: 'sk-test',
        usage: null,
        cacheUsage: null,
        attachmentResults: null,
        rawResponse: { provider: 'raw' },
        thoughtSignature: undefined,
        hasStartedStreaming: true,
        routeFailures: [],
        routeVia: 'primary',
      },
      compression: {
        seatConversation: { messages: [], scope: '1:all' },
        content: 'hello',
        builtContext: { originalSystemPrompt: 'System prompt', informRowIds: [] } as any,
        compressionEnabled: false,
        cheapLLMSelection: null,
        contextCompressionSettings: {
          enabled: true,
          windowSize: 5,
          compressionTargetTokens: 800,
          systemPromptTargetTokens: 1500,
          projectContextReinjectInterval: 5,
        },
        allProfiles: [],
      },
      triggers: {
        conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
        chatSettings: {
          cheapLLMSettings: { strategy: 'USER_DEFINED' },
          autoDetectRng: false,
        } as any,
        participantCharacters: characterMap([['char-1', { id: 'char-1', name: 'Friday', pronouns: null }]]),
        resolvedIdentity: { name: 'Friday', description: 'desc', characterId: 'char-1' },
        userCharacterId: undefined,
      },
    })

    expect(memoryTriggers.triggerTurnMemoryExtraction).toHaveBeenCalled()
  })

  it('finalizeMessageResponse runs multi-character memory hooks and assistant RNG auto-detection', async () => {
    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() } as any
    const encoder = new TextEncoder()

    ;(rngDetector.detectAndConvertRngPatterns as jest.Mock).mockReturnValue([
      { type: 'dice', rolls: '1d20', matchText: 'roll 1d20' },
    ])
    ;(rngHandler.executeRngTool as jest.Mock).mockResolvedValue({ success: true, summary: 'Rolled 12' })

    await finalizeMessageResponse({
      repos: repos as any,
      chatId: 'chat-1',
      userId: 'user-1',
      chat: {
        id: 'chat-1',
        participants: [
          { id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
          { id: 'participant-2', characterId: 'char-2', type: 'CHARACTER', controlledBy: 'user', status: 'active' },
        ],
        activeTypingParticipantId: 'participant-2',
        isDangerousChat: false,
      } as any,
      character: { id: 'char-1', name: 'Alice', aliases: [], pronouns: null } as any,
      characterParticipant: { id: 'participant-1', status: 'active' } as any,
      userParticipantId: 'participant-2',
      isMultiCharacter: true,
      isContinueMode: false,
      generatedImagePaths: [],
      toolMessages: [],
      connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      controller,
      encoder,
      streaming: {
        fullResponse: 'Please roll 1d20',
        effectiveProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
        effectiveApiKey: 'sk-test',
        usage: null,
        cacheUsage: null,
        attachmentResults: null,
        rawResponse: { provider: 'raw' },
        thoughtSignature: undefined,
        hasStartedStreaming: true,
        routeFailures: [],
        routeVia: 'primary',
      },
      compression: {
        seatConversation: { messages: [{ role: 'assistant', content: 'Hi', participantId: 'participant-2' }], scope: '1:all' },
        content: 'hello',
        builtContext: { originalSystemPrompt: 'System prompt', informRowIds: [] } as any,
        compressionEnabled: false,
        cheapLLMSelection: null,
        contextCompressionSettings: {
          enabled: true,
          windowSize: 5,
          compressionTargetTokens: 800,
          systemPromptTargetTokens: 1500,
          projectContextReinjectInterval: 5,
        },
        allProfiles: [],
      },
      triggers: {
        conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
        chatSettings: {
          cheapLLMSettings: { strategy: 'USER_DEFINED' },
          autoDetectRng: true,
        } as any,
        participantCharacters: characterMap([
          ['char-1', { id: 'char-1', name: 'Alice', pronouns: null }],
          ['char-2', { id: 'char-2', name: 'Bob', pronouns: null }],
        ]),
        resolvedIdentity: { name: 'User', description: 'desc', characterId: 'char-2' },
        userCharacterId: 'char-2',
      },
    })

    expect(rngHandler.executeRngTool).toHaveBeenCalled()

    // Pascal's trigger phrases are scanned in the same reply, from this
    // character's own perspective, AFTER the reply (and the dice) were saved.
    const runner = runTriggeredCustomTools as jest.Mock
    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner.mock.calls[0][0]).toMatchObject({
      userId: 'user-1',
      chatId: 'chat-1',
      content: 'Please roll 1d20',
      speaker: { participantId: 'participant-1', characterId: 'char-1' },
    })
    expect(runner.mock.calls[0][0]).not.toHaveProperty('characterIds')
    const runnerOrder = runner.mock.invocationCallOrder[0]
    for (const order of repos.chats.addMessage.mock.invocationCallOrder) {
      expect(order).toBeLessThan(runnerOrder)
    }
  })
})

/** Finalize a plain one-character turn over the given streaming state. */
const finalizeWith = (streamingOverrides: Record<string, unknown>, repos: ReturnType<typeof createMockRepos>, controller: { enqueue: jest.Mock }) =>
  finalizeMessageResponse({
    repos: repos as any,
    chatId: 'chat-1',
    userId: 'user-1',
    chat: {
      id: 'chat-1',
      participants: [
        { id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
      ],
      isDangerousChat: false,
    } as any,
    character: { id: 'char-1', name: 'Alice', aliases: ['Al'], pronouns: null } as any,
    characterParticipant: { id: 'participant-1', status: 'active' } as any,
    userParticipantId: null,
    isMultiCharacter: false,
    isContinueMode: false,
    generatedImagePaths: [],
    toolMessages: [],
    preGeneratedAssistantMessageId: 'assistant-trail',
    connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
    controller: controller as any,
    encoder: new TextEncoder(),
    streaming: {
      fullResponse: 'A reply, at length.',
      effectiveProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      effectiveApiKey: 'sk-test',
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      rawResponse: null,
      thoughtSignature: undefined,
      hasStartedStreaming: true,
      routeFailures: [],
      routeVia: 'primary',
      ...streamingOverrides,
    } as any,
    compression: {
      seatConversation: { messages: [], scope: '1:all' },
      content: 'Hello there',
      builtContext: { originalSystemPrompt: 'System prompt', informRowIds: [] } as any,
      compressionEnabled: false,
      cheapLLMSelection: null,
      contextCompressionSettings: { enabled: false } as any,
      allProfiles: [],
    },
    triggers: {
      conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
      chatSettings: { cheapLLMSettings: { strategy: 'USER_DEFINED' }, autoDetectRng: false } as any,
      participantCharacters: characterMap([['char-1', { id: 'char-1', name: 'Alice', pronouns: null }]]),
      resolvedIdentity: { name: 'Narrator', description: 'desc', characterId: null },
      userCharacterId: undefined,
    },
  })

/**
 * The route trail on the way out: what `saveAssistantMessage` writes, what the
 * `done` event carries, and the invariant that ties the trail's last entry to
 * the columns every existing reader consults.
 */
describe('message-finalizer.service — the route trail', () => {
  const understudy = { id: 'profile-2', name: 'Anthropic Sonnet', provider: 'ANTHROPIC', modelName: 'claude-sonnet-5' }

  const TRAIL = [
    {
      profileId: 'profile-1', profileName: 'OpenAI gpt-4.1', provider: 'OPENAI', modelName: 'gpt-4.1',
      via: 'primary' as const, outcome: 'failed' as const, trigger: 'network' as const,
      detail: 'Connection error.',
    },
    {
      profileId: 'profile-2', profileName: 'Anthropic Sonnet', provider: 'ANTHROPIC', modelName: 'claude-sonnet-5',
      via: 'understudy' as const, outcome: 'answered' as const,
    },
  ]

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('saveAssistantMessage persists a trail it is handed', async () => {
    const repos = createMockRepos()

    await saveAssistantMessage(
      repos as any, 'chat-1',
      { id: 'char-1', name: 'Alice' }, { id: 'participant-1', status: 'active' },
      'Final response', null, null, undefined, [], [],
      'assistant-1', 'ANTHROPIC', 'claude-sonnet-5',
      undefined, null, null, undefined,
      TRAIL,
    )

    expect(repos.chats.addMessage).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      provider: 'ANTHROPIC',
      modelName: 'claude-sonnet-5',
      routeTrail: TRAIL,
    }))
  })

  it('saveAssistantMessage writes NULL when it is handed no trail', async () => {
    const repos = createMockRepos()

    await saveAssistantMessage(
      repos as any, 'chat-1',
      { id: 'char-1', name: 'Alice' }, { id: 'participant-1', status: 'active' },
      'Final response', null, null, undefined, [], [],
      'assistant-1', 'OPENAI', 'gpt-4.1',
    )

    expect(repos.chats.addMessage).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      routeTrail: null,
    }))
  })

  it('composes the trail from the turn\'s failures, persists it, and sends it on the done event', async () => {
    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() }

    await finalizeWith({
      effectiveProfile: understudy as any,
      routeVia: 'understudy',
      routeFailures: [TRAIL[0]],
    }, repos, controller)

    const saved = repos.chats.addMessage.mock.calls[0][1] as any
    expect(saved.routeTrail).toEqual(TRAIL)
    // The columns every existing reader consults still name who answered, and
    // the trail's last entry agrees with them.
    expect(saved.provider).toBe('ANTHROPIC')
    expect(saved.modelName).toBe('claude-sonnet-5')
    const last = saved.routeTrail[saved.routeTrail.length - 1]
    expect(last.provider).toBe(saved.provider)
    expect(last.modelName).toBe(saved.modelName)

    expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      messageId: 'assistant-trail',
      routeTrail: TRAIL,
    }))
  })

  it('leaves the trail NULL on a turn where nothing stepped aside', async () => {
    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() }

    await finalizeWith({}, repos, controller)

    expect((repos.chats.addMessage.mock.calls[0][1] as any).routeTrail).toBeNull()
    expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({ routeTrail: null }))
  })
})

describe('message-finalizer.service — a reply with no finish reason (#1091)', () => {
  const unstated = { choices: [{ finish_reason: null }] }

  it.each([
    ['OpenRouter gave none', 'OPENROUTER', unstated, true],
    ['OpenRouter said stop', 'OPENROUTER', { choices: [{ finish_reason: 'stop' }] }, undefined],
    ['a compatible server gave none', 'OPENAI_COMPATIBLE', unstated, undefined],
  ])('saves the reply and marks its done event only when it may be cut short: %s', async (_what, provider, rawResponse, marked) => {
    jest.clearAllMocks()
    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() }
    await finalizeWith({ rawResponse, effectiveProfile: { id: 'profile-1', provider, modelName: 'm' } as any }, repos, controller)
    expect(repos.chats.addMessage).toHaveBeenCalled()
    const done = jest.mocked(streaming.encodeDoneEvent).mock.calls.at(-1)![1]
    expect(done.endedWithoutReason).toBe(marked)
  })
})

// ---------------------------------------------------------------------------
// Inform consumption
// ---------------------------------------------------------------------------

describe('message-finalizer.service — inform consumption', () => {
  const informRepos = () => {
    const repos = createMockRepos() as ReturnType<typeof createMockRepos> & {
      chatInforms: { markConsumed: jest.Mock }
    }
    repos.chatInforms = { markConsumed: jest.fn().mockResolvedValue(1) }
    return repos
  }

  const finalize = (
    informRowIds: string[],
    repos: ReturnType<typeof informRepos>,
    mailAlertsOwed: { vaultId: string; paths: string[] } | null = null,
  ) =>
    finalizeMessageResponse({
      repos: repos as any,
      chatId: 'chat-1',
      userId: 'user-1',
      chat: {
        id: 'chat-1',
        participants: [
          { id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' },
        ],
        isDangerousChat: false,
      } as any,
      character: { id: 'char-1', name: 'Alice', aliases: [], pronouns: null } as any,
      characterParticipant: { id: 'participant-1', status: 'active' } as any,
      userParticipantId: null,
      isMultiCharacter: false,
      isContinueMode: false,
      generatedImagePaths: [],
      toolMessages: [],
      preGeneratedAssistantMessageId: 'assistant-inform',
      connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      controller: { enqueue: jest.fn() } as any,
      encoder: new TextEncoder(),
      streaming: {
        fullResponse: 'She glances at the clock.',
        effectiveProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
        effectiveApiKey: 'sk-test',
        usage: null,
        cacheUsage: null,
        attachmentResults: null,
        rawResponse: null,
        thoughtSignature: undefined,
        hasStartedStreaming: true,
        routeFailures: [],
        routeVia: 'primary',
      } as any,
      compression: {
        seatConversation: { messages: [], scope: '1:all' },
        content: 'Hello there',
        builtContext: { originalSystemPrompt: 'System prompt', informRowIds, mailAlertsOwed } as any,
        compressionEnabled: false,
        cheapLLMSelection: null,
        contextCompressionSettings: { enabled: false } as any,
        allProfiles: [],
      },
      triggers: {
        conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
        chatSettings: { cheapLLMSettings: { strategy: 'USER_DEFINED' }, autoDetectRng: false } as any,
        participantCharacters: characterMap([['char-1', { id: 'char-1', name: 'Alice', pronouns: null }]]),
        resolvedIdentity: { name: 'Narrator', description: 'desc', characterId: null },
        userCharacterId: undefined,
      },
    })

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('marks this turn\'s rows consumed by the message that was actually saved', async () => {
    const repos = informRepos()

    await finalize(['row-1', 'row-2'], repos)

    expect(repos.chatInforms.markConsumed).toHaveBeenCalledWith(['row-1', 'row-2'], 'assistant-inform')
  })

  it('does not touch the table on a turn that carried no inform', async () => {
    const repos = informRepos()

    await finalize([], repos)

    expect(repos.chatInforms.markConsumed).not.toHaveBeenCalled()
  })

  it('leaves the rows pending when the save throws — the passage was never delivered', async () => {
    const repos = informRepos()
    repos.chats.addMessage.mockRejectedValueOnce(new Error('disk on fire'))

    await expect(finalize(['row-1'], repos)).rejects.toThrow('disk on fire')

    expect(repos.chatInforms.markConsumed).not.toHaveBeenCalled()
  })

  // Suparṇā's letters ride the same rule: marked alerted only once the reply
  // that read them is saved (bug 227), never at context-building time.
  it('marks the turn\'s announced letters alerted once the reply is saved', async () => {
    const repos = informRepos()
    const owed = { vaultId: 'vault-a', paths: ['Mail/one.md'] }

    await finalize([], repos, owed)

    expect(markMailAlertsDelivered).toHaveBeenCalledWith(owed, { chatId: 'chat-1', via: 'finalizer' })
  })

  it('leaves the letters unalerted when the save throws', async () => {
    const repos = informRepos()
    repos.chats.addMessage.mockRejectedValueOnce(new Error('disk on fire'))

    await expect(finalize([], repos, { vaultId: 'vault-a', paths: ['Mail/one.md'] })).rejects.toThrow('disk on fire')

    expect(markMailAlertsDelivered).not.toHaveBeenCalled()
  })
})

describe('message-finalizer.service — the scripted opener', () => {
  beforeEach(() => jest.clearAllMocks())

  it('saves the scripted first line as the opener\'s reply and closes it as a generated one is closed', async () => {
    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() } as any

    const result = await finalizeScriptedOpener({
      repos: repos as any,
      chatId: 'chat-1',
      userId: 'user-1',
      chat: {
        id: 'chat-1',
        participants: [{ id: 'participant-1', characterId: 'char-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active' }],
      } as any,
      character: { id: 'char-1', name: 'Alice' } as any,
      characterParticipant: { id: 'participant-1', status: 'active' },
      userParticipantId: null,
      isMultiCharacter: false,
      content: 'Welcome to the Drones Club, Alex.',
      connectionProfile: { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4.1' } as any,
      chatSettings: { cheapLLMSettings: { strategy: 'USER_DEFINED' } } as any,
      participantCharacters: new Map(),
      controller,
      encoder: new TextEncoder(),
    })

    // The speaker is recorded: an ASSISTANT row under the opener's seat, no model fields.
    expect(repos.chats.addMessage).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      role: 'ASSISTANT',
      content: 'Welcome to the Drones Club, Alex.',
      participantId: 'participant-1',
      provider: null,
      modelName: null,
    }))
    expect(result).toEqual(expect.objectContaining({ hasContent: true, messageId: expect.any(String) }))
    // The same tail as a generated reply: the done frame, the title check (the
    // context-summary fold, which carries the auto-title and the Lantern's
    // cue) and the danger classification. (Usage is accounted per provider call
    // in logLLMCall, never here.)
    expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({ messageId: result.messageId, participantId: 'participant-1' }))
    expect(memoryTriggers.triggerContextSummaryCheck).toHaveBeenCalled()
    expect(memoryTriggers.triggerChatDangerClassification).toHaveBeenCalled()
  })
})

/**
 * #548: a turn's thinking blocks are request-local. They ride on the turn
 * state only for the tool loop's next request; the reply that is saved, and
 * the `done` event the Salon reads, carry none of them.
 */
describe('message-finalizer.service — thinking blocks are never stored (#548)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('saves the reply, and sends the done event, without the turn\'s thinking blocks', async () => {
    const repos = createMockRepos()
    const controller = { enqueue: jest.fn() }

    await finalizeWith(
      {
        thinkingBlocks: [
          { type: 'thinking', thinking: 'A private chain of thought.', signature: 'sig-never-stored' },
          { type: 'redacted_thinking', data: 'opaque-never-stored' },
        ],
      },
      repos,
      controller,
    )

    const saved = repos.chats.addMessage.mock.calls.map((call) => call[1] as Record<string, unknown>)
    const reply = saved.find((m) => m.id === 'assistant-trail')
    expect(reply).toBeDefined()
    expect(reply).not.toHaveProperty('thinkingBlocks')
    for (const message of saved) {
      expect(JSON.stringify(message)).not.toMatch(/never-stored|private chain/)
    }
    for (const call of [...controller.enqueue.mock.calls, ...jest.mocked(streaming.encodeDoneEvent).mock.calls]) {
      expect(JSON.stringify(call)).not.toMatch(/never-stored|private chain/)
    }
  })
})
