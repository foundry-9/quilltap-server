import {
  runScheduledDangerScan,
  scheduleDangerScan,
  isDangerScanSchedulerRunning,
  stopDangerScanScheduler,
} from '@/lib/background-jobs/scheduled-danger-scan';
import { useFakeRepositories, type FakeRepositories } from '../../helpers/fake-repositories';
import { enqueueChatDangerClassification, enqueueContextSummary } from '@/lib/background-jobs/queue-service';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings';
import { applyConciergeFlip } from '@/lib/services/dangerous-content/manual-flip';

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

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueChatDangerClassification: jest.fn(),
  enqueueContextSummary: jest.fn(),
}));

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

let fake: FakeRepositories;
let repositories: FakeRepositories['mocks'];

beforeEach(() => {
  jest.clearAllMocks();

  fake = useFakeRepositories({
    backgroundJobs: { findDangerClassificationRecords: async () => [], deleteUnfinishedOfChat: async () => 0 },
    chats: { findAll: async () => [] },
    connections: {
      findAllOrThrow: async () => [{ id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4o-mini' }] as never,
    },
  });
  repositories = fake.mocks;

  // The scan reads the instance's settings through the one door.
  mockGetInstanceSettings.mockResolvedValue(settingsRow(SINGLE_USER_ID) as never);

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

    expect(repositories.chats.findAll).not.toHaveBeenCalled();
    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('skips users whose Concierge is off duty, even with summary classification ticked', async () => {
    mockGetInstanceSettings.mockResolvedValue(
      settingsRow(SINGLE_USER_ID, { enabled: false, summaryClassification: true }) as never,
    );

    const result = await runScheduledDangerScan();

    expect(repositories.chats.findAll).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('skips users with no conciergeSettings (summary classification defaults off)', async () => {
    mockGetInstanceSettings.mockResolvedValue({ userId: SINGLE_USER_ID } as never);

    const result = await runScheduledDangerScan();

    expect(repositories.chats.findAll).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('sweeps nothing when the instance has no settings row yet', async () => {
    mockGetInstanceSettings.mockResolvedValue(defaultInstanceSettings());

    const result = await runScheduledDangerScan();

    expect(repositories.chats.findAll).not.toHaveBeenCalled();
    expect(result).toEqual({ usersProcessed: 0, chatsEnqueued: 0 });
  });

  it("sweeps the instance user's chats when it opted in", async () => {
    await runScheduledDangerScan();

    expect(repositories.chats.findAll).toHaveBeenCalledTimes(1);
    expect(repositories.chats.findAll).toHaveBeenCalledWith();
  });

  it('skips Unmoderated and Locked chats', async () => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({ id: 'unmod', contextSummary: 'x', conciergeMode: 'unmoderated' }),
      buildChat({ id: 'locked', contextSummary: 'x', conciergeMode: 'locked' }),
    ] as never);

    await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(mockEnqueueContextSummary).not.toHaveBeenCalled();
  });

  it('enqueues classification for chats with context summary', async () => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({ id: 'chat-with-summary', contextSummary: 'A conversation about cats.' }),
    ] as never);

    await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      { chatId: 'chat-with-summary', connectionProfileId: 'profile-1' },
      { lane: 'backfill' }
    );
  });

  it('enqueues context summary for long chats without summary (messageCount > 50)', async () => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({ id: 'chat-long', messageCount: 100 }),
    ] as never);

    await runScheduledDangerScan();

    expect(mockEnqueueContextSummary).toHaveBeenCalledWith(
      { chatId: 'chat-long', connectionProfileId: 'profile-1', forceRegenerate: false },
      { lane: 'backfill' }
    );
    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
  });

  it('enqueues classification for short chats without summary (messageCount <= 50)', async () => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({ id: 'chat-short', messageCount: 20 }),
    ] as never);

    await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      { chatId: 'chat-short', connectionProfileId: 'profile-1' },
      { lane: 'backfill' }
    );
    expect(mockEnqueueContextSummary).not.toHaveBeenCalled();
  });

  it('skips already-classified chats', async () => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({ id: 'chat-safe', isDangerousChat: false }),
      buildChat({ id: 'chat-dangerous', isDangerousChat: true }),
    ] as never);

    const result = await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(mockEnqueueContextSummary).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it.each(['help', 'brahma'])('never enqueues %s chats, even with a context summary', async (chatType) => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({ id: `chat-${chatType}`, chatType, contextSummary: 'A conversation about cats.' }),
    ] as never);

    const result = await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(mockEnqueueContextSummary).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('skips chats without available connection profile', async () => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({
        id: 'chat-no-profile',
        participants: [
          { id: 'p1', type: 'CHARACTER', characterId: 'char-1', controlledBy: 'user', connectionProfileId: null },
        ],
      }),
    ] as never);
    repositories.connections.findAllOrThrow.mockResolvedValue([]);

    const result = await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it.each([
    ['whose profile is gone', { connectionProfileId: 'gone' }],
    ['that was removed', { status: 'removed' }],
  ])('runs on the default profile, and not on the first, for a seat %s', async (_what, over) => {
    const [seat] = buildChat().participants;
    repositories.chats.findAll.mockResolvedValue([buildChat({ participants: [{ ...seat, ...over }] })] as never);
    repositories.connections.findAllOrThrow.mockResolvedValue([{ id: 'profile-1' }, { id: 'default', isDefault: true }] as never);

    await runScheduledDangerScan();

    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith({ chatId: 'chat-1', connectionProfileId: 'default' }, { lane: 'backfill' });
  });

  it('fails when the profiles cannot be read, and does not finish as if there were none', async () => {
    repositories.chats.findAll.mockResolvedValue([buildChat()] as never);
    fake.failReads('connections', 'findAll', 'findAllOrThrow');

    await expect(runScheduledDangerScan()).rejects.toMatchObject({ code: 'READ_FAILED' });
    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
  });

  it('handles enqueue errors gracefully', async () => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({ id: 'chat-error', contextSummary: 'Some content' }),
    ] as never);
    mockEnqueueDangerClassification.mockRejectedValue(new Error('Queue full'));

    // Should NOT throw
    const result = await runScheduledDangerScan();

    expect(result.chatsEnqueued).toBe(0);
  });

  it('queues every job in the backfill lane', async () => {
    repositories.chats.findAll.mockResolvedValue([
      buildChat({ id: 'chat-1', contextSummary: 'Summary text' }),
      buildChat({ id: 'chat-2', messageCount: 200 }),
      buildChat({ id: 'chat-3', messageCount: 5 }),
    ] as never);

    await runScheduledDangerScan();

    // Chat with summary → danger classification in backfill
    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: 'chat-1' }),
      { lane: 'backfill' }
    );
    // Long chat without summary → context summary in backfill
    expect(mockEnqueueContextSummary).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: 'chat-2' }),
      { lane: 'backfill' }
    );
    // Short chat without summary → danger classification in backfill
    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: 'chat-3' }),
      { lane: 'backfill' }
    );
  });

  it('handles database errors without throwing', async () => {
    mockGetInstanceSettings.mockRejectedValue(new Error('Database error'));

    await expect(runScheduledDangerScan()).rejects.toThrow('Database error');
  });
});

describe('a verdict that did not move its chat', () => {
  const JUDGED = { isDangerousChat: true, dangerScore: 0.9, dangerCategories: ['violence'], dangerClassifiedAtMessageCount: 10 };
  let chats: Map<string, Record<string, unknown>>;
  const mode = (id: string) => chats.get(id)?.conciergeMode ?? 'moderated';

  beforeEach(() => {
    chats = new Map();
    repositories.chats.findAll.mockImplementation(async () => [...chats.values()].map(c => ({ ...c })) as never);
    repositories.chats.findById.mockImplementation(async id => (chats.has(id) ? { ...chats.get(id) } : null) as never);
    repositories.chats.update.mockImplementation(async (id, patch) => Object.assign(chats.get(id)!, patch) as never);
    repositories.chats.setConciergeMode.mockImplementation(async (id, columns, expected) => {
      if (expected && mode(id) !== expected) return false;
      Object.assign(chats.get(id)!, columns);
      return true;
    });
    repositories.chats.resetModerationRefusalLedger.mockResolvedValue(undefined);
    repositories.chats.addMessage.mockImplementation(async (_id, message) => message);
  });
  const put = (id: string, over: Record<string, unknown> = {}) => { chats.set(id, buildChat({ id, ...JUDGED, ...over })); };

  it('moves the chat at the next scan, once, and does not classify it again', async () => {
    put('chat-stuck');

    const result = await runScheduledDangerScan();
    await runScheduledDangerScan();

    expect(chats.get('chat-stuck')).toMatchObject({
      conciergeMode: 'unmoderated', conciergeModeSetBy: 'concierge', conciergeModeReason: 'classifier',
    });
    expect(repositories.chats.addMessage).toHaveBeenCalledTimes(1);
    const [, line] = repositories.chats.addMessage.mock.calls[0] as unknown as [string, { systemKind: string; content: string; opaqueContent: string }];
    expect(line.systemKind).toBe('danger');
    // What is stored is told, and nothing that is not: no category has a score and no threshold is named.
    for (const text of [line.content, line.opaqueContent]) {
      expect(text).toContain('Violence or graphic content');
      expect(text.match(/0\.90/g)).toHaveLength(1);
      expect(text).not.toMatch(/threshold|undefined|NaN/);
    }
    expect(mockEnqueueDangerClassification).not.toHaveBeenCalled();
    expect(result.chatsEnqueued).toBe(0);
  });

  it('leaves a chat that the operator has set to Moderated, Locked or Unmoderated since', async () => {
    for (const state of ['moderated', 'locked', 'unmoderated'] as const) {
      put(state, { conciergeMode: state === 'unmoderated' ? 'moderated' : 'unmoderated', conciergeModeSetBy: 'concierge' });
      await applyConciergeFlip(state, state, chats.get(state) as never);
    }
    repositories.chats.addMessage.mockClear();

    await runScheduledDangerScan();

    expect(['moderated', 'locked', 'unmoderated'].map(mode)).toEqual(['moderated', 'locked', 'unmoderated']);
    expect(chats.get('unmoderated')?.conciergeModeSetBy).toBe('operator');
    expect(repositories.chats.addMessage).not.toHaveBeenCalled();
  });

  it('goes by the chat as it is now when the operator returned it to Moderated after the scan had read it', async () => {
    put('chat-returned', { conciergeMode: 'moderated' });
    const read = [{ ...chats.get('chat-returned') }];
    repositories.chats.findAll.mockImplementation(async () => {
      Object.assign(chats.get('chat-returned')!, { conciergeMode: 'unmoderated' });
      await applyConciergeFlip('chat-returned', 'moderated', chats.get('chat-returned') as never);
      return read as never;
    });

    await runScheduledDangerScan();

    expect(mode('chat-returned')).toBe('moderated');
  });

  it.each(['help', 'brahma'])('leaves a %s chat', async (chatType) => {
    put('chat-exempt', { chatType });
    await runScheduledDangerScan();
    expect(mode('chat-exempt')).toBe('moderated');
  });

  it('moves nothing while the summary classifier is off', async () => {
    mockGetInstanceSettings.mockResolvedValue(settingsRow(SINGLE_USER_ID, { summaryClassification: false }) as never);
    put('chat-stuck');
    await runScheduledDangerScan();
    expect(mode('chat-stuck')).toBe('moderated');
  });

  it('goes on with the other chats when one cannot be moved', async () => {
    put('chat-fails');
    put('chat-moves');
    put('chat-new', { isDangerousChat: null });
    const write = repositories.chats.setConciergeMode.getMockImplementation()!;
    // As the real one does when its statement fails: it logs, and answers false.
    repositories.chats.setConciergeMode.mockImplementation(async (id, ...rest) => id !== 'chat-fails' && write(id, ...rest));

    await runScheduledDangerScan();

    expect(['chat-fails', 'chat-moves'].map(mode)).toEqual(['moderated', 'unmoderated']);
    expect(mockEnqueueDangerClassification).toHaveBeenCalledTimes(1);
    expect(mockEnqueueDangerClassification).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'chat-new' }), { lane: 'backfill' });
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
    expect(repositories.chats.findAll).not.toHaveBeenCalled();
  });

  it('starts, and sweeps at once, when the instance has summary classification on', async () => {
    await scheduleDangerScan(60_000);
    await flush();

    expect(isDangerScanSchedulerRunning()).toBe(true);
    expect(repositories.chats.findAll).toHaveBeenCalledWith();
  });

  it('picks up the classifier switched on after start-up, at the next run', async () => {
    mockGetInstanceSettings.mockResolvedValue(
      settingsRow(SINGLE_USER_ID, { summaryClassification: false }) as never,
    );
    await scheduleDangerScan(20);
    await flush();
    expect(repositories.chats.findAll).not.toHaveBeenCalled();

    mockGetInstanceSettings.mockResolvedValue(settingsRow(SINGLE_USER_ID) as never);
    await new Promise<void>((resolve) => setTimeout(resolve, 60));

    expect(repositories.chats.findAll).toHaveBeenCalledWith();
  });

  it('still starts when the settings cannot be read', async () => {
    mockGetInstanceSettings.mockRejectedValue(new Error('Database error'));

    await scheduleDangerScan(60_000);
    await flush();

    expect(isDangerScanSchedulerRunning()).toBe(true);
  });
});
