import {
  runScheduledDangerScan,
  scheduleDangerScan,
  isDangerScanSchedulerRunning,
  stopDangerScanScheduler,
} from '@/lib/background-jobs/scheduled-danger-scan';
import { getRepositories } from '@/lib/repositories/factory';
import { enqueueChatDangerClassification, enqueueContextSummary } from '@/lib/background-jobs/queue-service';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings';

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueChatDangerClassification: jest.fn(),
  enqueueContextSummary: jest.fn(),
}));

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockGetInstanceSettings = jest.mocked(getInstanceSettings);
const mockEnqueueDangerClassification = enqueueChatDangerClassification as jest.MockedFunction<typeof enqueueChatDangerClassification>;
const mockEnqueueContextSummary = enqueueContextSummary as jest.MockedFunction<typeof enqueueContextSummary>;

/** A settings row with the Concierge on duty and the summary classifier opted in (or not). */
const settingsRow = (userId: string, opts: { enabled?: boolean; summaryClassification?: boolean } = {}) => ({
  userId,
  conciergeSettings: {
    enabled: opts.enabled ?? true,
    autoSwitchAfterRefusals: 2,
    newChatsStartAs: 'moderated',
    display: { mode: 'SHOW', showWarningBadges: true },
    preScreen: {
      enabled: false,
      threshold: 0.7,
      scanTextChat: true,
      scanImagePrompts: true,
      scanImageGeneration: false,
      summaryClassification: opts.summaryClassification ?? true,
    },
  },
});

const buildChat = (overrides: Record<string, unknown> = {}) => ({
  id: 'chat-1',
  userId: SINGLE_USER_ID,
  participants: [
    {
      id: 'p1',
      type: 'CHARACTER',
      characterId: 'char-1',
      controlledBy: 'llm',
      connectionProfileId: 'profile-1',
    },
  ],
  title: 'Test Chat',
  contextSummary: null,
  messageCount: 10,
  isDangerousChat: null,
  dangerScore: null,
  dangerCategories: [],
  dangerClassifiedAt: null,
  dangerClassifiedAtMessageCount: null,
  ...overrides,
});

let repositories: any;

beforeEach(() => {
  jest.clearAllMocks();

  repositories = {
    chats: {
      findByUserId: jest.fn().mockResolvedValue([]),
    },
    connections: {
      findByUserId: jest.fn().mockResolvedValue([
        { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4o-mini' },
      ]),
    },
  };

  // The scan reads the instance's settings through the one door.
  mockGetInstanceSettings.mockResolvedValue(settingsRow(SINGLE_USER_ID) as never);

  mockGetRepositories.mockReturnValue(repositories);

  mockEnqueueDangerClassification.mockResolvedValue({
    jobId: 'job-1',
    isNew: true,
  });
  mockEnqueueContextSummary.mockResolvedValue('job-2');
});

describe('runScheduledDangerScan', () => {
  it('skips users without summary classification', async () => {
    mockGetInstanceSettings.mockResolvedValue(
      settingsRow(SINGLE_USER_ID, { summaryClassification: false }) as never,
    );

    const result = await runScheduledDangerScan();

    expect(repositories.chats.findByUserId).not.toHaveBeenCalled();
    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('skips users whose Concierge is off duty, even with summary classification ticked', async () => {
    mockGetInstanceSettings.mockResolvedValue(
      settingsRow(SINGLE_USER_ID, { enabled: false, summaryClassification: true }) as never,
    );

    const result = await runScheduledDangerScan();

    expect(repositories.chats.findByUserId).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('skips users with no conciergeSettings (summary classification defaults off)', async () => {
    mockGetInstanceSettings.mockResolvedValue({ userId: SINGLE_USER_ID } as never);

    const result = await runScheduledDangerScan();

    expect(repositories.chats.findByUserId).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('sweeps nothing when the instance has no settings row yet', async () => {
    mockGetInstanceSettings.mockResolvedValue(defaultInstanceSettings());

    const result = await runScheduledDangerScan();

    expect(repositories.chats.findByUserId).not.toHaveBeenCalled();
    expect(result).toEqual({ usersProcessed: 0, chatsEnqueued: 0 });
  });

  it("sweeps the instance user's chats when it opted in", async () => {
    await runScheduledDangerScan();

    expect(repositories.chats.findByUserId).toHaveBeenCalledTimes(1);
    expect(repositories.chats.findByUserId).toHaveBeenCalledWith(SINGLE_USER_ID);
  });

  it('skips Unmoderated and Locked chats', async () => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({ id: 'unmod', contextSummary: 'x', conciergeMode: 'unmoderated' }),
      buildChat({ id: 'locked', contextSummary: 'x', conciergeMode: 'locked' }),
    ]);

    await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(mockEnqueueContextSummary).not.toHaveBeenCalled();
  });

  it('enqueues classification for chats with context summary', async () => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({ id: 'chat-with-summary', contextSummary: 'A conversation about cats.' }),
    ]);

    await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      SINGLE_USER_ID,
      { chatId: 'chat-with-summary', connectionProfileId: 'profile-1' },
      { lane: 'backfill' }
    );
  });

  it('enqueues context summary for long chats without summary (messageCount > 50)', async () => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({ id: 'chat-long', messageCount: 100 }),
    ]);

    await runScheduledDangerScan();

    expect(mockEnqueueContextSummary).toHaveBeenCalledWith(
      SINGLE_USER_ID,
      { chatId: 'chat-long', connectionProfileId: 'profile-1', forceRegenerate: false },
      { lane: 'backfill' }
    );
    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
  });

  it('enqueues classification for short chats without summary (messageCount <= 50)', async () => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({ id: 'chat-short', messageCount: 20 }),
    ]);

    await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      SINGLE_USER_ID,
      { chatId: 'chat-short', connectionProfileId: 'profile-1' },
      { lane: 'backfill' }
    );
    expect(mockEnqueueContextSummary).not.toHaveBeenCalled();
  });

  it('skips already-classified chats', async () => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({ id: 'chat-safe', isDangerousChat: false }),
      buildChat({ id: 'chat-dangerous', isDangerousChat: true }),
    ]);

    const result = await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(mockEnqueueContextSummary).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it.each(['help', 'brahma'])('never enqueues %s chats, even with a context summary', async (chatType) => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({ id: `chat-${chatType}`, chatType, contextSummary: 'A conversation about cats.' }),
    ]);

    const result = await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(mockEnqueueContextSummary).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('skips chats without available connection profile', async () => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({
        id: 'chat-no-profile',
        participants: [
          { id: 'p1', type: 'CHARACTER', characterId: 'char-1', controlledBy: 'user', connectionProfileId: null },
        ],
      }),
    ]);
    repositories.connections.findByUserId.mockResolvedValue([]);

    const result = await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('handles enqueue errors gracefully', async () => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({ id: 'chat-error', contextSummary: 'Some content' }),
    ]);
    mockEnqueueDangerClassification.mockRejectedValue(new Error('Queue full'));

    // Should NOT throw
    const result = await runScheduledDangerScan();

    expect(result.chatsEnqueued).toBe(0);
  });

  it('queues every job in the backfill lane', async () => {
    repositories.chats.findByUserId.mockResolvedValue([
      buildChat({ id: 'chat-1', contextSummary: 'Summary text' }),
      buildChat({ id: 'chat-2', messageCount: 200 }),
      buildChat({ id: 'chat-3', messageCount: 5 }),
    ]);

    await runScheduledDangerScan();

    // Chat with summary → danger classification in backfill
    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatId: 'chat-1' }),
      { lane: 'backfill' }
    );
    // Long chat without summary → context summary in backfill
    expect(mockEnqueueContextSummary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatId: 'chat-2' }),
      { lane: 'backfill' }
    );
    // Short chat without summary → danger classification in backfill
    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatId: 'chat-3' }),
      { lane: 'backfill' }
    );
  });

  it('handles database errors without throwing', async () => {
    mockGetInstanceSettings.mockRejectedValue(new Error('Database error'));

    await expect(runScheduledDangerScan()).rejects.toThrow('Database error');
  });
});

describe('scheduleDangerScan', () => {
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  afterEach(async () => {
    stopDangerScanScheduler();
    // Let the start-up run finish, so the next test's start-up run is not
    // skipped as an overlap.
    await flush();
  });

  it.each([
    ['summary classification is off', settingsRow(SINGLE_USER_ID, { summaryClassification: false })],
    ['the Concierge is off duty', settingsRow(SINGLE_USER_ID, { enabled: false, summaryClassification: true })],
    ['the row has no Concierge settings', { userId: SINGLE_USER_ID }],
    ['no settings have been saved', null],
  ])('starts even when %s, and its runs sweep nothing', async (_case, settings) => {
    mockGetInstanceSettings.mockResolvedValue((settings ?? defaultInstanceSettings()) as never);

    await scheduleDangerScan(60_000);
    await flush();

    expect(isDangerScanSchedulerRunning()).toBe(true);
    expect(mockGetInstanceSettings).toHaveBeenCalled();
    expect(repositories.chats.findByUserId).not.toHaveBeenCalled();
  });

  it('starts, and sweeps at once, when the instance has summary classification on', async () => {
    await scheduleDangerScan(60_000);
    await flush();

    expect(isDangerScanSchedulerRunning()).toBe(true);
    expect(repositories.chats.findByUserId).toHaveBeenCalledWith(SINGLE_USER_ID);
  });

  it('picks up the classifier switched on after start-up, at the next run', async () => {
    mockGetInstanceSettings.mockResolvedValue(
      settingsRow(SINGLE_USER_ID, { summaryClassification: false }) as never,
    );
    await scheduleDangerScan(20);
    await flush();
    expect(repositories.chats.findByUserId).not.toHaveBeenCalled();

    mockGetInstanceSettings.mockResolvedValue(settingsRow(SINGLE_USER_ID) as never);
    await new Promise<void>((resolve) => setTimeout(resolve, 60));

    expect(repositories.chats.findByUserId).toHaveBeenCalledWith(SINGLE_USER_ID);
  });

  it('still starts when the settings cannot be read', async () => {
    mockGetInstanceSettings.mockRejectedValue(new Error('Database error'));

    await scheduleDangerScan(60_000);
    await flush();

    expect(isDangerScanSchedulerRunning()).toBe(true);
  });
});
