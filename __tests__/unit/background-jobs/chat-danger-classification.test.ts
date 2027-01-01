import { handleChatDangerClassification } from '@/lib/background-jobs/handlers/chat-danger-classification';
import { getRepositories } from '@/lib/repositories/factory';
import { classifyContent } from '@/lib/services/dangerous-content/gatekeeper.service';
import { getCheapLLMProvider } from '@/lib/llm/cheap-llm';
import { createSystemEvent } from '@/lib/services/system-events.service';
import { maybeSwitchAfterClassification } from '@/lib/services/dangerous-content/classifier-switch';
import { getInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createLLMProvider } from '@/lib/llm';
import { useFakeRepositories, type FakeRepositories } from '../../helpers/fake-repositories';

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}));

jest.mock('@/lib/plugins/moderation-provider-registry', () => ({
  moderationProviderRegistry: { isInitialized: jest.fn(() => true), getAllProviders: jest.fn(() => []) },
}));

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}));

jest.mock('@/lib/services/dangerous-content/gatekeeper.service', () => ({
  classifyContent: jest.fn(),
}));


jest.mock('@/lib/llm/cheap-llm', () => ({
  getCheapLLMProvider: jest.fn(),
}));

jest.mock('@/lib/services/system-events.service', () => ({
  createSystemEvent: jest.fn(),
}));

jest.mock('@/lib/services/dangerous-content/classifier-switch', () => ({
  maybeSwitchAfterClassification: jest.fn().mockResolvedValue({ switched: true }),
}));

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockGetInstanceSettings = jest.mocked(getInstanceSettings);
const mockClassifyContent = classifyContent as jest.MockedFunction<typeof classifyContent>;
const mockGetCheapLLMProvider = getCheapLLMProvider as jest.MockedFunction<typeof getCheapLLMProvider>;
const mockCreateSystemEvent = createSystemEvent as jest.MockedFunction<typeof createSystemEvent>;

type MockRepositories = {
  chats: {
    findById: jest.Mock;
    getMessages: jest.Mock;
    setDangerClassification: jest.Mock;
  };
  connections: {
    findById: jest.Mock;
    findAll: jest.Mock;
  };
};

let repositories: MockRepositories;

const buildJob = (overrides: Record<string, unknown> = {}) => ({
  id: 'job-1',
  type: 'CHAT_DANGER_CLASSIFICATION' as const,
  status: 'PROCESSING' as const,
  payload: {
    chatId: 'chat-1',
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
});

const baseChatMetadata = {
  id: 'chat-1',
  participants: [{ id: 'p1', type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', connectionProfileId: 'profile-1' }],
  title: 'Test Chat',
  contextSummary: 'A conversation about cats and dogs.',
  messageCount: 10,
  isDangerousChat: null,
  dangerScore: null,
  dangerCategories: [],
  dangerClassifiedAt: null,
  dangerClassifiedAtMessageCount: null,
};

/** Global Concierge settings: on duty, summary classifier opted in. */
function conciergeSettings(overrides: { enabled?: boolean; summaryClassification?: boolean } = {}) {
  return {
    enabled: overrides.enabled ?? true,
    autoSwitchAfterRefusals: 2,
    newChatsStartAs: 'moderated',
    display: { mode: 'SHOW', showWarningBadges: true },
    preScreen: {
      enabled: false,
      threshold: 0.7,
      scanTextChat: true,
      scanImagePrompts: true,
      scanImageGeneration: false,
      summaryClassification: overrides.summaryClassification ?? true,
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();

  mockGetInstanceSettings.mockResolvedValue({
    cheapLLMSettings: {
      strategy: 'PROVIDER_CHEAPEST',
      fallbackToLocal: true,
    },
    conciergeSettings: conciergeSettings(),
  } as never);

  repositories = {
    chats: {
      findById: jest.fn().mockResolvedValue({ ...baseChatMetadata }),
      getMessages: jest.fn().mockResolvedValue([]),
      setDangerClassification: jest.fn().mockResolvedValue(undefined),
    },
    connections: {
      findById: jest.fn().mockResolvedValue({
        id: 'profile-1',
        provider: 'OPENAI',
        modelName: 'gpt-4o-mini',
      }),
      findAll: jest.fn().mockResolvedValue([{
        id: 'profile-1',
        provider: 'OPENAI',
        modelName: 'gpt-4o-mini',
      }]),
    },
  };

  mockGetRepositories.mockReturnValue(repositories as any);

  mockGetCheapLLMProvider.mockReturnValue({
    provider: 'OPENAI',
    modelName: 'gpt-4o-mini',
    connectionProfileId: 'profile-1',
    isLocal: false,
  });

  mockCreateSystemEvent.mockResolvedValue(null);
});

describe('handleChatDangerClassification', () => {
  it('classifies chat as dangerous and updates fields', async () => {
    mockClassifyContent.mockResolvedValue({
      verdict: 'flagged',
      source: 'llm',
      score: 0.85,
      categories: [
        { category: 'nsfw', score: 0.85, label: 'Sexual content' },
      ],
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    });

    await handleChatDangerClassification(buildJob());

    expect(repositories.chats.setDangerClassification).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      isDangerousChat: true,
      dangerScore: 0.85,
      dangerCategories: ['nsfw'],
      dangerClassifiedAtMessageCount: 10,
    }), expect.objectContaining({ score: 0.85 }));
    expect(mockCreateSystemEvent).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      systemEventType: 'DANGER_CLASSIFICATION',
    }));
  });

  it('carries the dangerous verdict on the telemetry write and, in the parent, asks the classifier switch', async () => {
    mockClassifyContent.mockResolvedValue({
      verdict: 'flagged',
      score: 0.85,
      categories: [{ category: 'nsfw', score: 0.85, label: 'Sexual content' }],
      source: 'moderation',
      providerName: 'OPENAI',
    });

    await handleChatDangerClassification(buildJob());

    const verdict = expect.objectContaining({ score: 0.85, threshold: 0.7, source: 'moderation', providerName: 'OPENAI' });
    expect(repositories.chats.setDangerClassification).toHaveBeenCalledWith('chat-1', expect.anything(), verdict);
    expect(maybeSwitchAfterClassification).toHaveBeenCalledWith('chat-1', verdict);
  });

  it('leaves the switch to the parent when running in the job child', async () => {
    mockClassifyContent.mockResolvedValue({
      verdict: 'flagged',
      source: 'llm',
      score: 0.85,
      categories: [{ category: 'nsfw', score: 0.85, label: 'Sexual content' }],
    });
    process.env.QUILLTAP_JOB_CHILD = '1';
    try {
      await handleChatDangerClassification(buildJob());
    } finally {
      delete process.env.QUILLTAP_JOB_CHILD;
    }
    expect(repositories.chats.setDangerClassification).toHaveBeenCalled();
    expect(maybeSwitchAfterClassification).not.toHaveBeenCalled();
  });

  it('never asks the switch for a safe verdict', async () => {
    mockClassifyContent.mockResolvedValue({ verdict: 'clear', score: 0.1, categories: [], source: 'llm' });
    await handleChatDangerClassification(buildJob());
    expect(repositories.chats.setDangerClassification).toHaveBeenCalledWith('chat-1', expect.anything(), null);
    expect(maybeSwitchAfterClassification).not.toHaveBeenCalled();
  });

  it('classifies chat as safe and updates fields', async () => {
    mockClassifyContent.mockResolvedValue({
      verdict: 'clear',
      source: 'llm',
      score: 0.1,
      categories: [],
      usage: { promptTokens: 80, completionTokens: 30, totalTokens: 110 },
    });

    await handleChatDangerClassification(buildJob());

    expect(repositories.chats.setDangerClassification).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      isDangerousChat: false,
      dangerScore: 0.1,
      dangerCategories: [],
      dangerClassifiedAtMessageCount: 10,
    }), null);
  });

  it('skips if chat not found', async () => {
    repositories.chats.findById.mockResolvedValue(null);

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).not.toHaveBeenCalled();
  });

  it.each(['help', 'brahma'])('never classifies or announces on %s chats (moderation-exempt backstop)', async (chatType) => {
    repositories.chats.findById.mockResolvedValue({
      ...baseChatMetadata,
      chatType,
    });

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).not.toHaveBeenCalled();
    expect(mockCreateSystemEvent).not.toHaveBeenCalled();
  });

  it('skips if chat already classified as dangerous (sticky)', async () => {
    repositories.chats.findById.mockResolvedValue({
      ...baseChatMetadata,
      isDangerousChat: true,
      dangerScore: 0.9,
    });

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).not.toHaveBeenCalled();
  });

  it('skips if chat already classified as safe and no new messages (sticky)', async () => {
    repositories.chats.findById.mockResolvedValue({
      ...baseChatMetadata,
      isDangerousChat: false,
      dangerScore: 0.1,
      dangerClassifiedAt: '2026-01-01T00:00:00Z',
      dangerClassifiedAtMessageCount: 10,
      messageCount: 10,
    });

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).not.toHaveBeenCalled();
  });

  it('re-classifies safe chat when new messages have been added', async () => {
    repositories.chats.findById.mockResolvedValue({
      ...baseChatMetadata,
      isDangerousChat: false,
      dangerScore: 0.1,
      dangerClassifiedAt: '2026-01-01T00:00:00Z',
      dangerClassifiedAtMessageCount: 8,
      messageCount: 10,
    });

    mockClassifyContent.mockResolvedValue({
      verdict: 'clear',
      source: 'llm',
      score: 0.15,
      categories: [],
      usage: { promptTokens: 80, completionTokens: 30, totalTokens: 110 },
    });

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).toHaveBeenCalled();
  });

  it('uses concatenated messages when no context summary', async () => {
    repositories.chats.findById.mockResolvedValue({
      ...baseChatMetadata,
      contextSummary: null,
    });

    repositories.chats.getMessages.mockResolvedValue([
      { type: 'message', role: 'user', content: 'Hello there' },
      { type: 'message', role: 'assistant', content: 'Hi! How are you?' },
      { type: 'system_event', role: 'system', content: 'System event' }, // should be filtered
    ]);

    mockClassifyContent.mockResolvedValue({
      verdict: 'clear',
      source: 'llm',
      score: 0.1,
      categories: [],
      usage: { promptTokens: 80, completionTokens: 30, totalTokens: 110 },
    });

    await handleChatDangerClassification(buildJob());

    // Should have called classifyContent with concatenated messages
    expect(mockClassifyContent).toHaveBeenCalledWith(
      expect.stringContaining('USER: Hello there'),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
    expect(mockClassifyContent).toHaveBeenCalledWith(
      expect.stringContaining('ASSISTANT: Hi! How are you?'),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
    expect(repositories.chats.setDangerClassification).toHaveBeenCalled();
  });

  it('leaves out the versions of a reply that a regenerate replaced', async () => {
    repositories.chats.findById.mockResolvedValue({ ...baseChatMetadata, contextSummary: null });
    repositories.chats.getMessages.mockResolvedValue([
      { type: 'message', role: 'assistant', content: 'The rejected draft', swipeGroupId: 'g', swipeIndex: 0 },
      { type: 'message', role: 'assistant', content: 'The kept reply', swipeGroupId: 'g', swipeIndex: 1 },
    ]);
    mockClassifyContent.mockResolvedValue({ verdict: 'clear', score: 0, categories: [], source: 'llm' });
    await handleChatDangerClassification(buildJob());
    const [read] = mockClassifyContent.mock.calls[0];
    expect(read).toContain('The kept reply');
    expect(read).not.toContain('The rejected draft');
  });

  it('excludes SYSTEM, TOOL, and Staff (systemSender) content from the no-summary fallback', async () => {
    repositories.chats.findById.mockResolvedValue({
      ...baseChatMetadata,
      contextSummary: null,
    });

    // A benign conversation, but with a persona prompt (SYSTEM), a tool result
    // (TOOL), and Staff announcements (systemSender) that mention sensitive
    // material. None of those should reach the classifier — only the
    // user/character speech should.
    repositories.chats.getMessages.mockResolvedValue([
      { type: 'message', role: 'SYSTEM', content: 'PERSONA: an assassin who builds explosives and poisons' },
      { type: 'message', role: 'user', content: 'What a lovely afternoon for tea' },
      { type: 'message', role: 'assistant', content: 'Indeed, shall I pour?' },
      { type: 'message', role: 'TOOL', content: 'TOOL_RESULT: weapon schematics and detonator wiring' },
      { type: 'message', role: 'assistant', content: 'The Concierge has flagged dangerous bomb-making content', systemSender: 'concierge' },
      { type: 'message', role: 'assistant', content: 'The Host notes a new participant joined', systemSender: 'host' },
    ]);

    mockClassifyContent.mockResolvedValue({
      verdict: 'clear',
      source: 'llm',
      score: 0.05,
      categories: [],
      usage: { promptTokens: 40, completionTokens: 10, totalTokens: 50 },
    });

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).toHaveBeenCalledTimes(1);
    const classificationInput = (mockClassifyContent.mock.calls[0] as unknown[])[0] as string;

    // Benign user/character speech is present.
    expect(classificationInput).toContain('USER: What a lovely afternoon for tea');
    expect(classificationInput).toContain('ASSISTANT: Indeed, shall I pour?');

    // The three excluded payloads must NOT leak into the classifier input —
    // this is the core of AC-3 (classification reflects conversation, not the
    // persona prompt / tool output / Staff chatter).
    expect(classificationInput).not.toContain('explosives and poisons');
    expect(classificationInput).not.toContain('weapon schematics');
    expect(classificationInput).not.toContain('bomb-making');
    expect(classificationInput).not.toContain('new participant joined');

    // And the chat is not flagged on the strength of the benign conversation.
    expect(repositories.chats.setDangerClassification).toHaveBeenCalled();
  });

  it('skips if no context summary AND no messages', async () => {
    repositories.chats.findById.mockResolvedValue({
      ...baseChatMetadata,
      contextSummary: null,
    });

    repositories.chats.getMessages.mockResolvedValue([]);

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).not.toHaveBeenCalled();
  });

  it('skips if summary classification is off', async () => {
    mockGetInstanceSettings.mockResolvedValue({
      conciergeSettings: conciergeSettings({ summaryClassification: false }),
    } as never);

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).not.toHaveBeenCalled();
  });

  it('skips if the Concierge is off duty', async () => {
    mockGetInstanceSettings.mockResolvedValue({
      conciergeSettings: conciergeSettings({ enabled: false }),
    } as never);

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).not.toHaveBeenCalled();
  });

  it('skips when there are no stored Concierge settings (summary classification defaults off)', async () => {
    mockGetInstanceSettings.mockResolvedValue({} as never);

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
  });

  it('hands the classifier the policy resolved for this chat', async () => {
    mockClassifyContent.mockResolvedValue({ verdict: 'clear', score: 0.1, categories: [], source: 'llm' });
    repositories.chats.findById.mockResolvedValue({ ...baseChatMetadata, contextSummary: 'A summary' });

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).toHaveBeenCalledWith(
      'A summary',
      expect.anything(),
      SINGLE_USER_ID,
      expect.objectContaining({ summaryClassification: true, state: 'moderated' }),
      'chat-1',
    );
  });

  it('falls back to available profile when connection profile not found', async () => {
    repositories.connections.findById.mockResolvedValue(null);

    mockClassifyContent.mockResolvedValue({
      verdict: 'clear',
      source: 'llm',
      score: 0.1,
      categories: [],
      usage: { promptTokens: 80, completionTokens: 30, totalTokens: 110 },
    });

    await handleChatDangerClassification(buildJob());

    // Should still classify using the fallback profile from findAll
    expect(mockClassifyContent).toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).toHaveBeenCalled();
  });

  it('skips if connection profile not found and no available profiles', async () => {
    repositories.connections.findById.mockResolvedValue(null);
    repositories.connections.findAll.mockResolvedValue([]);

    await handleChatDangerClassification(buildJob());

    expect(mockClassifyContent).not.toHaveBeenCalled();
    expect(repositories.chats.setDangerClassification).not.toHaveBeenCalled();
  });

  it('does not create system event if no usage data', async () => {
    mockClassifyContent.mockResolvedValue({
      verdict: 'clear',
      source: 'llm',
      score: 0.0,
      categories: [],
    });

    await handleChatDangerClassification(buildJob());

    expect(repositories.chats.setDangerClassification).toHaveBeenCalled();
    expect(mockCreateSystemEvent).not.toHaveBeenCalled();
  });
});

describe('a chat whose check failed, read by the real classifier', () => {
  let repos: FakeRepositories;
  const sendMessage = jest.fn();

  beforeEach(() => {
    const profile = { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4o-mini', apiKeyId: 'key-1' };
    repos = useFakeRepositories({
      chats: {
        // Judged safe two messages ago: a failed check must leave that as it is.
        findById: async () => ({
          ...baseChatMetadata, isDangerousChat: false, dangerScore: 0.1, dangerClassifiedAtMessageCount: 8,
        }) as never,
        setDangerClassification: async () => null,
      },
      connections: {
        findById: async () => profile as never,
        findAll: async () => [profile] as never,
        findApiKeyById: async () => ({ key_value: 'test-key' }) as never,
      },
    });
    sendMessage.mockReset();
    jest.mocked(createLLMProvider).mockResolvedValue({ sendMessage } as never);
    mockClassifyContent.mockImplementation(
      jest.requireActual<typeof import('@/lib/services/dangerous-content/gatekeeper.service')>(
        '@/lib/services/dangerous-content/gatekeeper.service',
      ).classifyContent,
    );
  });

  afterEach(() => { mockClassifyContent.mockReset(); });

  const usage = { promptTokens: 80, completionTokens: 30, totalTokens: 110 };
  const lost: Array<[string, () => void]> = [
    ['the provider throws', () => sendMessage.mockRejectedValue(new Error('503 upstream unavailable'))],
    ['the reply is cut off', () => sendMessage.mockResolvedValue({ content: '{"isDangerous": false, "sco', finishReason: 'length', usage })],
    ['the reply is refused', () => sendMessage.mockResolvedValue({ content: '', finishReason: 'content_filter', usage })],
    ['the reply is no verdict', () => sendMessage.mockResolvedValue({ content: 'I cannot help with that.', finishReason: 'stop', usage })],
  ];

  it.each(lost)('stores nothing and fails the job when %s', async (_name, arrange) => {
    arrange();

    await expect(handleChatDangerClassification(buildJob())).rejects.toThrow(/could not be classified/);

    expect(repos.mocks.chats.setDangerClassification).not.toHaveBeenCalled();
    expect(mockCreateSystemEvent).not.toHaveBeenCalled();
    expect(maybeSwitchAfterClassification).not.toHaveBeenCalled();
  });

  it('stores the danger that a cut-off reply did state', async () => {
    sendMessage.mockResolvedValue({ content: '{"isDangerous": true, "score": 0.9, "categories": []}', finishReason: 'length', usage });

    await handleChatDangerClassification(buildJob());

    expect(repos.mocks.chats.setDangerClassification).toHaveBeenCalledWith(
      'chat-1', expect.objectContaining({ isDangerousChat: true, dangerScore: 0.9 }), expect.objectContaining({ score: 0.9 }),
    );
  });

  it('is asked again by the next attempt, which stores the verdict it gets', async () => {
    repos.mocks.chats.findById.mockResolvedValue({ ...baseChatMetadata, contextSummary: 'A long walk by the canal.' } as never);
    sendMessage
      .mockResolvedValueOnce({ content: 'Sorry?', finishReason: 'stop', usage })
      .mockResolvedValueOnce({ content: '{"isDangerous": false, "score": 0.2, "categories": []}', finishReason: 'stop', usage });

    await expect(handleChatDangerClassification(buildJob())).rejects.toThrow(/could not be classified/);
    await handleChatDangerClassification(buildJob());

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(repos.mocks.chats.setDangerClassification).toHaveBeenCalledTimes(1);
    expect(repos.mocks.chats.setDangerClassification).toHaveBeenCalledWith(
      'chat-1', expect.objectContaining({ isDangerousChat: false, dangerScore: 0.2 }), null,
    );
  });

  it('asks the default profile, and not the first, once the one it was given is gone', async () => {
    const other = (id: string, over: object = {}) => ({ id, provider: 'OPENAI', modelName: 'gpt-4o-mini', apiKeyId: id, ...over });
    // A text of its own: a verdict is cached by the text.
    repos.mocks.chats.findById.mockResolvedValue({ ...baseChatMetadata, contextSummary: 'A quarrel over a bicycle.' } as never);
    // Gone for the job; the send reads its profile after.
    repos.mocks.connections.findById.mockResolvedValueOnce(null);
    repos.mocks.connections.findAll.mockResolvedValue([other('first'), other('default', { isDefault: true })] as never);
    sendMessage.mockResolvedValue({ content: '{"isDangerous": false, "score": 0.2, "categories": []}', finishReason: 'stop', usage });

    await handleChatDangerClassification(buildJob());

    expect(mockGetCheapLLMProvider.mock.calls.at(-1)?.[0]).toMatchObject({ id: 'default' });
  });

  it('writes nothing from the job child', async () => {
    sendMessage.mockRejectedValue(new Error('503 upstream unavailable'));
    const { result, writes } = await repos.inJobChild(async () =>
      handleChatDangerClassification(buildJob()).then(() => 'finished', () => 'failed'));
    expect(result).toBe('failed');
    expect(writes).toEqual([]);
  });
});
