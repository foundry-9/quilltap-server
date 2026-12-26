import { handleContextSummary } from '@/lib/background-jobs/handlers/context-summary';
import { getRepositories } from '@/lib/repositories/factory';
import { generateContextSummary, isContextSummaryFoldInFlight } from '@/lib/chat/context-summary';
import { enqueueChatDangerClassification } from '@/lib/background-jobs/queue-service';
import { getInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnThis(),
  },
}));

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

// The handler delegates summary generation to generateContextSummary in
// @/lib/chat/context-summary (rewritten in 8957382f). Mock the delegate
// directly — this test is about the danger-classification chaining that
// runs *after* the delegate succeeds, not about summary generation itself.
jest.mock('@/lib/chat/context-summary', () => ({
  generateContextSummary: jest.fn(),
  isContextSummaryFoldInFlight: jest.fn(() => false),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueChatDangerClassification: jest.fn(),
}));


const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockGetInstanceSettings = jest.mocked(getInstanceSettings);
const mockGenerateContextSummary = generateContextSummary as jest.MockedFunction<typeof generateContextSummary>;
const mockEnqueueDangerClassification = enqueueChatDangerClassification as jest.MockedFunction<typeof enqueueChatDangerClassification>;

const buildJob = (overrides: Record<string, unknown> = {}) => ({
  id: 'job-1',
  type: 'CONTEXT_SUMMARY' as const,
  status: 'PROCESSING' as const,
  payload: {
    chatId: 'chat-1',
    connectionProfileId: 'profile-1',
    forceRegenerate: false,
    ...overrides,
  },
  priority: 400,
  attempts: 0,
  maxAttempts: 3,
  lastError: null,
  scheduledAt: new Date().toISOString(),
  startedAt: new Date().toISOString(),
  completedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

/** Global Concierge settings: on duty, summary classifier opted in (or not). */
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

let repositories: any;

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
      findById: jest.fn().mockResolvedValue({
        id: 'chat-1',
        contextSummary: '',
        lastRenameCheckInterchange: 0,
      }),
      getMessages: jest.fn().mockResolvedValue([
        { type: 'message', role: 'user', content: 'Hello' },
        { type: 'message', role: 'assistant', content: 'Hi there' },
      ]),
      update: jest.fn().mockResolvedValue(undefined),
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

  mockGenerateContextSummary.mockResolvedValue({
    success: true,
    wasGenerated: true,
    summary: 'Updated summary text',
    usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
  });

  mockEnqueueDangerClassification.mockResolvedValue({
    jobId: 'chained-job-1',
    isNew: true,
  });
});

describe('Context Summary → Danger Classification Chaining', () => {
  it('chains danger classification after successful summary update', async () => {
    await handleContextSummary(buildJob());

    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      { chatId: 'chat-1', connectionProfileId: 'profile-1' },
      { lane: 'foreground' }
    );
  });

  it('does not chain if summary classification is off', async () => {
    mockGetInstanceSettings.mockResolvedValue({
      conciergeSettings: conciergeSettings({ summaryClassification: false }),
    } as never);

    await handleContextSummary(buildJob());

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
  });

  it('does not chain if the Concierge is off duty', async () => {
    mockGetInstanceSettings.mockResolvedValue({
      conciergeSettings: conciergeSettings({ enabled: false }),
    } as never);

    await handleContextSummary(buildJob());

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
  });

  it.each(['unmoderated', 'locked'] as const)('does not chain for a %s chat', async (conciergeMode) => {
    repositories.chats.findById.mockResolvedValue({
      id: 'chat-1',
      contextSummary: '',
      lastRenameCheckInterchange: 0,
      conciergeMode,
    });

    await handleContextSummary(buildJob());

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
  });

  it.each([
    ['there are too few turns to fold', { success: false, wasGenerated: false, error: 'Not enough turns to fold' }],
    ['the model declines', { success: true, wasGenerated: false }],
  ])('chains, in the same lane, when no summary was made because %s (#924)', async (_label, result) => {
    mockGenerateContextSummary.mockResolvedValue(result as never);

    await handleContextSummary({ ...buildJob(), priority: 100 });

    expect(mockEnqueueDangerClassification).toHaveBeenCalledTimes(1);
    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      { chatId: 'chat-1', connectionProfileId: 'profile-1' },
      { lane: 'backfill' }
    );
  });

  it('does not chain without a summary when the classifier is off', async () => {
    mockGenerateContextSummary.mockResolvedValue({ success: false, wasGenerated: false } as never);
    mockGetInstanceSettings.mockResolvedValue({
      conciergeSettings: conciergeSettings({ summaryClassification: false }),
    } as never);

    await handleContextSummary(buildJob());

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
  });

  it('a summary lost to a timeout fails the job for a retry and chains nothing', async () => {
    mockGenerateContextSummary.mockResolvedValue({ success: false, wasGenerated: false, timedOut: true, error: 'timed out' } as never);

    await expect(handleContextSummary(buildJob())).rejects.toThrow();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
  });

  describe('a summary that was not kept (#1102)', () => {
    const superseded = { success: false, wasGenerated: false, superseded: true, error: 'changed' } as never;
    const kept = { success: true, wasGenerated: true, summary: 'Afresh.' } as never;

    it('folds again when the chat changed under the fold, then chains once', async () => {
      mockGenerateContextSummary.mockResolvedValueOnce(superseded).mockResolvedValueOnce(kept);

      await handleContextSummary(buildJob());

      expect(mockGenerateContextSummary).toHaveBeenCalledTimes(2);
      expect(mockEnqueueDangerClassification).toHaveBeenCalledTimes(1);
    });

    it('folds again when the summary it got was withdrawn meanwhile (a fold it joined)', async () => {
      const row = (contextSummary: string | null) => ({ id: 'chat-1', contextSummary, lastRenameCheckInterchange: 0 });
      repositories.chats.findById
        .mockResolvedValueOnce(row(null)) // the job's own read
        .mockResolvedValueOnce(row(null)) // after the joined fold: withdrawn
        .mockResolvedValue(row('Afresh.'));
      mockGenerateContextSummary.mockResolvedValue(kept);

      await handleContextSummary(buildJob());

      expect(mockGenerateContextSummary).toHaveBeenCalledTimes(2);
    });

    describe('when a fold it joined failed', () => {
      const failed = { success: false, wasGenerated: false, error: 'The provider said no' } as never;
      const joins = (...answers: boolean[]) =>
        answers.forEach((a) => jest.mocked(isContextSummaryFoldInFlight).mockReturnValueOnce(a));

      it.each([
        ['with an ordinary error', failed],
        ['on a timeout', { success: false, wasGenerated: false, timedOut: true, error: 'timed out' } as never],
      ])('%s, makes a fold of its own', async (_label, result) => {
        joins(true);
        mockGenerateContextSummary.mockResolvedValueOnce(result).mockResolvedValueOnce(kept);

        await handleContextSummary(buildJob());

        expect(mockGenerateContextSummary).toHaveBeenCalledTimes(2);
        expect(mockEnqueueDangerClassification).toHaveBeenCalledTimes(1);
      });

      it('takes the failure of its own fold as the answer', async () => {
        joins(true, false);
        mockGenerateContextSummary.mockResolvedValue(failed);

        await handleContextSummary(buildJob());

        expect(mockGenerateContextSummary).toHaveBeenCalledTimes(2);
      });

      it('fails the job for a retry when it only ever joined failing folds', async () => {
        joins(true, true, true);
        mockGenerateContextSummary.mockResolvedValue(failed);

        await expect(handleContextSummary(buildJob())).rejects.toThrow('kept failing');

        expect(mockGenerateContextSummary).toHaveBeenCalledTimes(3);
      });
    });

    it('fails the job for a retry when the chat keeps changing', async () => {
      mockGenerateContextSummary.mockResolvedValue(superseded);

      await expect(handleContextSummary(buildJob())).rejects.toThrow('kept changing');

      expect(mockGenerateContextSummary).toHaveBeenCalledTimes(3);
      expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    });
  });

  it('does not fail summary job if chaining throws', async () => {
    mockEnqueueDangerClassification.mockRejectedValue(new Error('Queue error'));

    // Should NOT throw
    await handleContextSummary(buildJob());

    // Summary generation should still have completed
    expect(mockGenerateContextSummary).toHaveBeenCalled();
  });

  it("chains in the summary job's own lane: a scan's summary classifies in backfill", async () => {
    await handleContextSummary({ ...buildJob(), priority: 100 });

    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      expect.anything(),
      { lane: 'backfill' }
    );
  });
});
