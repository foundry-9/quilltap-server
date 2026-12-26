/**
 * Tests for the rebuild-summary action
 * (POST /api/v1/chats/[id]?action=rebuild-summary).
 *
 * These pin what it clears (the row, the summary's whisper and the characters'
 * vault copies, all before the job is queued), what it deliberately leaves alone (`lastFullRebuildTurn`
 * — zeroing it would route the rebuild into the single-shot path this action
 * exists to avoid), that it enqueues once, and that it refuses a room whose own
 * turn loop is running.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueContextSummary: jest.fn(),
}));

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}));

const mockUpdate = jest.fn();
const mockFindById = jest.fn();
const mockGetMessages = jest.fn();
const mockDeleteMessagesByIds = jest.fn();
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    chats: {
      findById: mockFindById,
      update: mockUpdate,
      getMessages: mockGetMessages,
      deleteMessagesByIds: mockDeleteMessagesByIds,
    },
  }),
}));

const mockRemoveFromVaults = jest.fn();
jest.mock('@/lib/file-storage/conversation-summary-vault-bridge', () => ({
  writeConversationSummaryToVaults: jest.fn(),
  computeConversationStats: jest.fn(),
  removeConversationSummariesFromVaults: (...args: unknown[]) => mockRemoveFromVaults(...args),
}));

import { handleRebuildSummary } from '@/server/routes/v1/chats/[id]/actions/rebuild-summary';
import { enqueueContextSummary } from '@/lib/background-jobs/queue-service';
import { publishRealtime } from '@/lib/realtime/bus';

const enqueue = enqueueContextSummary as jest.MockedFunction<typeof enqueueContextSummary>;
const publish = publishRealtime as jest.MockedFunction<typeof publishRealtime>;

const CHAT_ID = '11111111-1111-4111-8111-111111111111';
const PROFILE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROFILE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type AnyRecord = Record<string, unknown>;

function makeChat(over: AnyRecord = {}) {
  return {
    id: CHAT_ID,
    chatType: 'roleplay',
    contextSummary: 'Vivienne and Charlie are on their first real date.',
    lastSummaryTurn: 15,
    lastFullRebuildTurn: 50,
    compactionGeneration: 3,
    participants: [
      { id: 'p-1', type: 'CHARACTER', characterId: 'char-a', connectionProfileId: PROFILE_B },
      { id: 'p-2', type: 'CHARACTER', characterId: 'char-b', connectionProfileId: null },
    ],
    ...over,
  } as never;
}

function makeCtx(options: { profiles?: AnyRecord[] } = {}) {
  const update = mockUpdate;
  const findAll = jest.fn(async () => options.profiles ?? [{ id: PROFILE_A }, { id: PROFILE_B }]);

  const ctx = {
    user: { id: 'user-1' },
    repos: { connections: { findAll } },
  } as never;

  return { ctx, update, findAll };
}

beforeEach(() => {
  jest.clearAllMocks();
  enqueue.mockResolvedValue('job-1');
  mockUpdate.mockReset().mockResolvedValue(undefined);
  mockFindById.mockReset().mockResolvedValue(makeChat());
  mockGetMessages.mockReset().mockResolvedValue([]);
  mockDeleteMessagesByIds.mockReset().mockResolvedValue(1);
  mockRemoveFromVaults.mockReset().mockResolvedValue(undefined);
});

describe('handleRebuildSummary', () => {
  it('clears the summary, its anchors and the fold cursor in one update', async () => {
    const { ctx, update } = makeCtx();

    const res = await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true, jobId: 'job-1' });

    expect(update).toHaveBeenCalledTimes(1);
    const [id, patch] = update.mock.calls[0] as unknown as [string, AnyRecord];
    expect(id).toBe(CHAT_ID);
    expect(patch.contextSummary).toBeNull();
    expect(patch.summaryAnchorMessageIds).toEqual([]);
    expect(patch.lastSummaryTurn).toBe(0);
  });

  it('leaves lastFullRebuildTurn alone so the rebuild stays on the bounded fold path', async () => {
    const { ctx, update } = makeCtx();

    await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    const [, patch] = update.mock.calls[0] as unknown as [string, AnyRecord];
    expect(patch).not.toHaveProperty('lastFullRebuildTurn');
  });

  it('enqueues exactly one summary job, and not the single-shot path', async () => {
    const { ctx } = makeCtx();

    await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith({
      chatId: CHAT_ID,
      connectionProfileId: PROFILE_B,
      forceRegenerate: false,
    });
  });

  it('falls back to the first profile when the cast has none of its own', async () => {
    const { ctx } = makeCtx();

    await handleRebuildSummary(
      CHAT_ID,
      makeChat({ participants: [{ id: 'p-1', type: 'CHARACTER', connectionProfileId: null }] }),
      ctx
    );

    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ connectionProfileId: PROFILE_A })
    );
  });

  it('publishes the chats topic so the summary panel re-reads', async () => {
    const { ctx } = makeCtx();

    await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    expect(publish).toHaveBeenCalledWith('chats', CHAT_ID);
  });

  it('refuses an autonomous room that is currently running', async () => {
    const { ctx, update } = makeCtx();

    const res = await handleRebuildSummary(
      CHAT_ID,
      makeChat({ chatType: 'autonomous', runState: 'running' }),
      ctx
    );

    expect(res.status).toBe(409);
    expect(update).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('allows a paused autonomous room', async () => {
    const { ctx, update } = makeCtx();

    const res = await handleRebuildSummary(
      CHAT_ID,
      makeChat({ chatType: 'autonomous', runState: 'paused' }),
      ctx
    );

    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('refuses when there is no connection profile to source a summariser from', async () => {
    const { ctx, update } = makeCtx({ profiles: [] });

    const res = await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    expect(res.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('does not enqueue when the clearing update fails', async () => {
    const { ctx, update } = makeCtx();
    update.mockRejectedValueOnce(new Error('database on fire') as never);

    const res = await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    expect(res.status).toBe(500);
    expect(enqueue).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(mockDeleteMessagesByIds).not.toHaveBeenCalled();
    expect(mockRemoveFromVaults).not.toHaveBeenCalled();
  });

  it('takes the copies out of the characters’ vaults before the job is queued (#1093)', async () => {
    const { ctx } = makeCtx();
    const vaultCopies = new Set(['char-a', 'char-b', 'char-elsewhere']);
    mockRemoveFromVaults.mockImplementation(async (input: { chatId: string; participantCharacterIds: string[] }) => {
      expect(input.chatId).toBe(CHAT_ID);
      input.participantCharacterIds.forEach((id) => vaultCopies.delete(id));
    });
    let copiesWhenQueued: string[] | undefined;
    enqueue.mockImplementation(async () => {
      copiesWhenQueued = [...vaultCopies];
      return 'job-1';
    });

    const res = await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    expect(res.status).toBe(200);
    expect(copiesWhenQueued).toEqual(['char-elsewhere']);
  });

  it('takes the old summary’s whisper out of the chat before the job is queued', async () => {
    const { ctx, update } = makeCtx();
    mockGetMessages.mockResolvedValue([
      {
        type: 'message', id: 'w-3', role: 'ASSISTANT', systemSender: 'librarian',
        content: 'The story so far', summaryAnchor: { compactionGeneration: 3 },
      },
      { type: 'message', id: 'm-1', role: 'ASSISTANT', content: 'A line.' },
    ]);

    await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    const [, patch] = update.mock.calls[0] as unknown as [string, AnyRecord];
    expect(patch.compactionGeneration).toBe(4);
    expect(mockDeleteMessagesByIds).toHaveBeenCalledWith(CHAT_ID, ['w-3']);
    expect(mockDeleteMessagesByIds.mock.invocationCallOrder[0]).toBeLessThan(
      enqueue.mock.invocationCallOrder[0]
    );
  });

  it('withdraws a summary stored after the request read the chat (#1102)', async () => {
    const { ctx, update } = makeCtx();
    // A fold landed in between: the row is a generation further on.
    mockFindById.mockResolvedValue(makeChat({ compactionGeneration: 4 }));
    mockGetMessages.mockResolvedValue([
      {
        type: 'message', id: 'w-4', role: 'ASSISTANT', systemSender: 'librarian',
        content: 'The story so far', summaryAnchor: { compactionGeneration: 4 },
      },
    ]);

    await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    const [, patch] = update.mock.calls[0] as unknown as [string, AnyRecord];
    expect(patch.compactionGeneration).toBe(5);
    expect(mockDeleteMessagesByIds).toHaveBeenCalledWith(CHAT_ID, ['w-4']);
  });

  it('still queues the rebuild when the whisper and the copies cannot be removed', async () => {
    const { ctx } = makeCtx();
    mockGetMessages.mockRejectedValue(new Error('db error'));
    mockRemoveFromVaults.mockRejectedValue(new Error('vault error'));

    const res = await handleRebuildSummary(CHAT_ID, makeChat(), ctx);

    expect(res.status).toBe(200);
    expect(mockRemoveFromVaults).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('clears copies left behind even when the chat has no summary now', async () => {
    const { ctx } = makeCtx();

    await handleRebuildSummary(CHAT_ID, makeChat({ contextSummary: null }), ctx);

    expect(mockRemoveFromVaults).toHaveBeenCalledWith({
      chatId: CHAT_ID,
      participantCharacterIds: ['char-a', 'char-b'],
    });
  });
});
