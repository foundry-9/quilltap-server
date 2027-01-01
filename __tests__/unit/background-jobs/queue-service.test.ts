import {
  enqueueJob,
  newJobRow,
  normalizeJobPriorities,
  enqueueEmbeddingGenerateMany,
  enqueueMemoryExtraction,
  enqueueMemoryExtractionBatch,
  enqueueCharacterAvatarGeneration,
  enqueueContextSummary,
  recordTurnReadThrough,
  turnExtractionWaitUntil,
  turnReadThrough,
  enqueueDeduped,
  enqueueEmbeddingGenerate,
  enqueueSceneStateTracking,
  enqueueChatDangerClassification,
  enqueueConversationRender,
  enqueueTitleUpdate,
  enqueueStoryBackgroundGeneration,
  getJobStatus,
  getQueueStats,
  cancelJob,
  getPendingJobsForChat,
  cleanupFinishedJobs,
  releaseHeldAvatarRefreshes,
} from '@/lib/background-jobs/queue-service';
import * as queueService from '@/lib/background-jobs/queue-service';
import { getRepositories } from '@/lib/repositories/factory';
import { ensureProcessorRunning } from '@/lib/background-jobs/processor';

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    // The real logger exposes `child`; modules that build a scoped logger at
    // import time (the realtime bus, reached through the activity registry)
    // need it present on the mock too.
    child: jest.fn(() => ({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    })),
  },
}));

jest.mock('@/lib/background-jobs/processor', () => ({
  ensureProcessorRunning: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

type MockBackgroundJobRepo = {
  create: jest.Mock;
  createBatch: jest.Mock;
  findById: jest.Mock;
  getStats: jest.Mock;
  cancel: jest.Mock;
  findPendingForChat: jest.Mock;
  findAbsorbers: jest.Mock;
  update: jest.Mock;
  markReleasedFromHold: jest.Mock;
  updateQueuedPayload: jest.Mock;
  updateQueuedPriority: jest.Mock;
  cleanupOldJobsByStatus: jest.Mock;
};

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockEnsureProcessorRunning = ensureProcessorRunning as jest.MockedFunction<typeof ensureProcessorRunning>;

let backgroundJobs: MockBackgroundJobRepo;
/** The queue `findAbsorbers` reads: filtered by type and status, as the repository does. */
let queued: Array<{ id: string; type: string; status: string; payload: Record<string, unknown>; scheduledAt?: string; priority?: number }>;

beforeEach(() => {
  jest.clearAllMocks();
  queued = [];

  backgroundJobs = {
    create: jest.fn().mockResolvedValue({ id: 'job-123' }),
    createBatch: jest.fn().mockResolvedValue(['job-1', 'job-2']),
    findById: jest.fn().mockResolvedValue({ id: 'job-1' }),
    getStats: jest.fn().mockResolvedValue({ pending: 1, processing: 0, completed: 0, failed: 0, dead: 0, paused: 0 }),
    cancel: jest.fn().mockResolvedValue(true),
    findPendingForChat: jest.fn().mockResolvedValue([{ id: 'job-77' }]),
    findAbsorbers: jest.fn(async (type: string, statuses: string[]) =>
      queued.filter(j => j.type === type && statuses.includes(j.status))),
    update: jest.fn().mockResolvedValue({}),
    markReleasedFromHold: jest.fn().mockResolvedValue(true),
    updateQueuedPayload: jest.fn().mockResolvedValue(true),
    updateQueuedPriority: jest.fn().mockResolvedValue(true),
    cleanupOldJobsByStatus: jest.fn().mockResolvedValue({ completed: 3, dead: 1 }),
  };

  mockGetRepositories.mockReturnValue({ backgroundJobs } as any);
});

describe('enqueueJob', () => {
  it('creates a job with default options and ensures the processor runs', async () => {
    const payload = { key: 'value' };

    const id = await enqueueJob('MEMORY_EXTRACTION', payload);

    expect(id).toBe('job-123');
    expect(backgroundJobs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MEMORY_EXTRACTION',
        payload,
        priority: 200,
        status: 'PENDING',
        attempts: 0,
        maxAttempts: 3,
      })
    );
    expect(mockEnsureProcessorRunning).toHaveBeenCalledTimes(1);
  });

  it('applies enqueue options for lane, attempts, and scheduling', async () => {
    const scheduledAt = new Date('2024-01-01T10:00:00.000Z');

    await enqueueJob('CONTEXT_SUMMARY', {}, {
      lane: 'backfill',
      maxAttempts: 8,
      scheduledAt,
    });

    expect(backgroundJobs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        priority: 100,
        maxAttempts: 8,
        scheduledAt: scheduledAt.toISOString(),
      })
    );
  });
});

describe('enqueue helpers', () => {
  it('enqueues a per-turn memory extraction job and returns the job id', async () => {
    const payload = {
      chatId: 'chat-1',
      turnOpenerMessageId: 'user-msg-1',
      connectionProfileId: 'profile-1',
    };

    const result = await enqueueMemoryExtraction(payload);

    expect(result).toBe('job-123');
    expect(backgroundJobs.create).toHaveBeenCalledWith(expect.objectContaining({ payload }));
  });
});

describe('enqueueMemoryExtractionBatch', () => {
  const basePayload = {
    userId: 'user-1',
    chatId: 'chat-1',
    connectionProfileId: 'profile-1',
  };

  it('creates one MEMORY_EXTRACTION job per turn opener', async () => {
    const ids = await enqueueMemoryExtractionBatch(
      basePayload.chatId,
      basePayload.connectionProfileId,
      ['user-msg-1', 'user-msg-2'],
    );

    expect(ids).toEqual(['job-1', 'job-2']);
    expect(backgroundJobs.createBatch).toHaveBeenCalledTimes(1);
    const createdJobs = backgroundJobs.createBatch.mock.calls[0][0];
    expect(createdJobs).toHaveLength(2);
    expect(createdJobs[0]).toMatchObject({
      type: 'MEMORY_EXTRACTION',
      payload: {
        chatId: basePayload.chatId,
        turnOpenerMessageId: 'user-msg-1',
        connectionProfileId: basePayload.connectionProfileId,
      },
    });
    expect(createdJobs[1]).toMatchObject({
      payload: {
        chatId: basePayload.chatId,
        turnOpenerMessageId: 'user-msg-2',
        connectionProfileId: basePayload.connectionProfileId,
      },
    });
    expect(mockEnsureProcessorRunning).toHaveBeenCalledTimes(1);
  });

  it('returns an empty array and skips processor startup when there are no turn openers', async () => {
    const ids = await enqueueMemoryExtractionBatch(
      basePayload.chatId,
      basePayload.connectionProfileId,
      [],
    );

    expect(ids).toEqual([]);
    expect(backgroundJobs.createBatch).not.toHaveBeenCalled();
    expect(mockEnsureProcessorRunning).not.toHaveBeenCalled();
  });
});

describe('queue lookups and maintenance', () => {
  it('proxies to the repository for queue stats and job lookups', async () => {
    const stats = await getQueueStats();
    expect(backgroundJobs.getStats).toHaveBeenCalledWith();
    expect(stats).toEqual({ pending: 1, processing: 0, completed: 0, failed: 0, dead: 0, paused: 0 });

    await getJobStatus('job-10');
    expect(backgroundJobs.findById).toHaveBeenCalledWith('job-10');

    await getPendingJobsForChat('chat-99');
    expect(backgroundJobs.findPendingForChat).toHaveBeenCalledWith('chat-99');
  });

  it('cancels jobs through the repository', async () => {
    const success = await cancelJob('job-22');
    expect(success).toBe(true);
    expect(backgroundJobs.cancel).toHaveBeenCalledWith('job-22');
  });

  it('reaps finished jobs with per-status retention windows (7d completed, 30d dead)', async () => {
    const now = new Date('2024-02-01T00:00:00.000Z').getTime();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now);

    const result = await cleanupFinishedJobs();

    expect(result).toEqual({ completed: 3, dead: 1 });
    expect(backgroundJobs.cleanupOldJobsByStatus).toHaveBeenCalledTimes(1);
    const [completedCutoff, deadCutoff]: [Date, Date] =
      backgroundJobs.cleanupOldJobsByStatus.mock.calls[0];
    // COMPLETED window = 7 days, DEAD window = 30 days.
    expect(completedCutoff.toISOString()).toBe('2024-01-25T00:00:00.000Z');
    expect(deadCutoff.toISOString()).toBe('2024-01-02T00:00:00.000Z');

    spy.mockRestore();
  });
});

describe('enqueueCharacterAvatarGeneration', () => {
  const payload = { chatId: 'chat-1', characterId: 'char-1' } as any;

  it('collapses onto a still-PENDING avatar job for the same character', async () => {
    queued = [{ id: 'avatar-pending', type: 'CHARACTER_AVATAR_GENERATION', status: 'PENDING', payload }];

    const result = await enqueueCharacterAvatarGeneration(payload);

    expect(result).toEqual({ jobId: 'avatar-pending', isNew: false });
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it('enqueues a fresh job when the only avatar job is already PROCESSING', async () => {
    // A processing job has built its prompt; an outfit change after that must not be absorbed.
    queued = [{ id: 'avatar-running', type: 'CHARACTER_AVATAR_GENERATION', status: 'PROCESSING', payload }];

    const result = await enqueueCharacterAvatarGeneration(payload);

    expect(result.isNew).toBe(true);
    expect(result.jobId).toBe('job-123');
    expect(backgroundJobs.create).toHaveBeenCalledTimes(1);
  });

  it('holds an automatic refresh until the next turn with the HELD status and an ordinary scheduledAt', async () => {
    const before = new Date().toISOString();
    await enqueueCharacterAvatarGeneration({ ...payload, awaitingTurn: true });

    expect(backgroundJobs.findAbsorbers).toHaveBeenCalledWith('CHARACTER_AVATAR_GENERATION', ['HELD'], {
      payloadField: 'chatId', payloadValue: 'chat-1',
    });
    const created = backgroundJobs.create.mock.calls[0][0];
    expect(created).toEqual(expect.objectContaining({
      status: 'HELD',
      payload: expect.objectContaining({ awaitingTurn: true }),
    }));
    // Its creation time, not a far-future sentinel.
    expect(created.scheduledAt >= before).toBe(true);
    expect(created.scheduledAt <= new Date().toISOString()).toBe(true);
  });

  it('collapses later automatic refreshes onto the held job', async () => {
    const held = { ...payload, awaitingTurn: true };
    queued = [{ id: 'avatar-held', type: 'CHARACTER_AVATAR_GENERATION', status: 'HELD', payload: held }];

    const result = await enqueueCharacterAvatarGeneration(held);

    expect(result).toEqual({ jobId: 'avatar-held', isNew: false });
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it('never parks a manual regenerate inside a held job', async () => {
    queued = [{ id: 'avatar-held', type: 'CHARACTER_AVATAR_GENERATION', status: 'HELD', payload: { ...payload, awaitingTurn: true } }];

    const result = await enqueueCharacterAvatarGeneration({ ...payload, force: true });

    expect(result.isNew).toBe(true);
    const created = backgroundJobs.create.mock.calls[0][0];
    expect(created.status).toBe('PENDING');
  });

  it('never collapses a held refresh into a PENDING job, released or manual', async () => {
    queued = [
      { id: 'released', type: 'CHARACTER_AVATAR_GENERATION', status: 'PENDING', payload: { ...payload, awaitingTurn: true } },
      { id: 'manual', type: 'CHARACTER_AVATAR_GENERATION', status: 'PENDING', payload },
    ];

    const result = await enqueueCharacterAvatarGeneration({ ...payload, awaitingTurn: true });

    expect(result).toEqual({ jobId: 'job-123', isNew: true });
    expect(backgroundJobs.create.mock.calls[0][0].status).toBe('HELD');
  });
});

describe('held avatar refreshes', () => {
  const heldJob = (id: string, characterId: string) => ({
    id,
    type: 'CHARACTER_AVATAR_GENERATION',
    status: 'HELD',
    payload: { chatId: 'chat-1', characterId, awaitingTurn: true },
  });

  it('releases every held refresh for the chat at once', async () => {
    queued = [
      heldJob('held-a', 'char-a'),
      heldJob('held-b', 'char-b'),
      // Already released: not touched again.
      { ...heldJob('released', 'char-c'), status: 'PENDING' },
      // A manual job: never held.
      { id: 'manual', type: 'CHARACTER_AVATAR_GENERATION', status: 'PENDING', payload: { chatId: 'chat-1', characterId: 'char-d' } },
    ];

    const released = await releaseHeldAvatarRefreshes('chat-1');

    expect(released).toBe(2);
    expect(backgroundJobs.findAbsorbers).toHaveBeenCalledWith('CHARACTER_AVATAR_GENERATION', ['HELD'], {
      payloadField: 'chatId', payloadValue: 'chat-1',
    });
    expect(backgroundJobs.markReleasedFromHold.mock.calls.map(c => c[0])).toEqual(['held-a', 'held-b']);
    expect(backgroundJobs.update).not.toHaveBeenCalled();
    expect(mockEnsureProcessorRunning).toHaveBeenCalled();
  });

  it('counts the release from its read, not the write return (undefined in the job child)', async () => {
    queued = [heldJob('held-a', 'char-a')];
    backgroundJobs.markReleasedFromHold.mockResolvedValue(undefined);

    expect(await releaseHeldAvatarRefreshes('chat-1')).toBe(1);
  });

  it('does nothing when nothing is held', async () => {
    expect(await releaseHeldAvatarRefreshes('chat-1')).toBe(0);
    expect(backgroundJobs.markReleasedFromHold).not.toHaveBeenCalled();
    expect(mockEnsureProcessorRunning).not.toHaveBeenCalled();
  });

  it('never throws on a failed read', async () => {
    backgroundJobs.findAbsorbers.mockRejectedValueOnce(new Error('db down'));
    await expect(releaseHeldAvatarRefreshes('chat-1')).resolves.toBe(0);
  });
});

describe('an avatar request that differs from the waiting one (#901)', () => {
  const slots = (top: string[]) => ({ top, bottom: [], footwear: [], accessories: [], hair: [] });
  const base = { chatId: 'chat-1', characterId: 'char-1' };
  const first = { ...base, imageProfileId: 'profile-x', equippedSlotsOverride: slots(['shirt']), force: true };
  const waiting = (payload: Record<string, unknown>, status = 'PENDING') =>
    [{ id: 'waiting', type: 'CHARACTER_AVATAR_GENERATION', status, payload }];

  it('replaces the waiting payload when the profile and the outfit change', async () => {
    queued = waiting(first);
    const second = { ...first, imageProfileId: 'profile-y', equippedSlotsOverride: slots(['coat']) };

    expect(await enqueueCharacterAvatarGeneration(second)).toEqual({ jobId: 'waiting', isNew: false });

    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledTimes(1);
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', second);
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it('the latest press wins when it carries no fitting-room outfit', async () => {
    queued = waiting(first);
    const second = { ...base, imageProfileId: 'profile-x', force: true };
    await enqueueCharacterAvatarGeneration(second);
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', second);
  });

  it('writes nothing for the same request, whatever the order of its slots', async () => {
    queued = waiting(first);
    const { top, ...rest } = first.equippedSlotsOverride;
    await enqueueCharacterAvatarGeneration({ ...first, equippedSlotsOverride: { ...rest, top } });
    queued = waiting({ ...base, imageProfileId: 'profile-x', force: true });
    await enqueueCharacterAvatarGeneration({ ...base, imageProfileId: 'profile-x', force: true, equippedSlotsOverride: null });

    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it.each([
    ['was claimed in between', () => backgroundJobs.updateQueuedPayload.mockResolvedValue(false)],
    ['cannot be written', () => backgroundJobs.updateQueuedPayload.mockRejectedValue(new Error('disk full'))],
  ])('queues a new job when the waiting one %s', async (_label, arrange) => {
    arrange();
    queued = waiting(first);
    const second = { ...first, imageProfileId: 'profile-y' };

    expect(await enqueueCharacterAvatarGeneration(second)).toEqual({ jobId: 'job-123', isNew: true });
    expect(backgroundJobs.create).toHaveBeenCalledWith(expect.objectContaining({ payload: second }));
  });

  it("takes the job child's buffered write (undefined) as done", async () => {
    backgroundJobs.updateQueuedPayload.mockResolvedValue(undefined);
    queued = waiting(first);
    expect((await enqueueCharacterAvatarGeneration({ ...first, imageProfileId: 'profile-y' })).isNew).toBe(false);
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it('keeps a waiting reroll when an automatic request arrives, and turns an automatic one into a reroll', async () => {
    const automatic = { ...base, imageProfileId: 'profile-y' };
    queued = waiting(first);
    expect((await enqueueCharacterAvatarGeneration(automatic)).jobId).toBe('waiting');
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();

    queued = waiting(automatic);
    await enqueueCharacterAvatarGeneration({ ...automatic, force: true });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', { ...automatic, force: true });
  });

  it('a held refresh takes a changed image profile and stays held', async () => {
    const held = { ...base, imageProfileId: 'profile-x', awaitingTurn: true };
    queued = waiting(held, 'HELD');
    await enqueueCharacterAvatarGeneration({ ...held, imageProfileId: 'profile-y' });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'HELD', { ...held, imageProfileId: 'profile-y' });
  });
});

describe('enqueueContextSummary (#924)', () => {
  const payload = { chatId: 'c1', connectionProfileId: 'p', forceRegenerate: false };
  const waiting = (status: string) => [{ id: 'summary', type: 'CONTEXT_SUMMARY', status, payload }];

  it('a queued summary for the chat absorbs the request', async () => {
    queued = waiting('PENDING');
    expect(await enqueueContextSummary(payload)).toBe('summary');
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it('a running one, another chat, or an ordinary fold beside a full rebuild does not', async () => {
    queued = waiting('PROCESSING');
    expect(await enqueueContextSummary(payload)).toBe('job-123');
    queued = waiting('PENDING');
    expect(await enqueueContextSummary({ ...payload, chatId: 'c2' })).toBe('job-123');
    expect(await enqueueContextSummary({ ...payload, forceRegenerate: true })).toBe('job-123');
  });
});

describe('a waiting job is raised to the lane of the request it absorbs (#1010)', () => {
  const payload = { chatId: 'c1', connectionProfileId: 'p', forceRegenerate: false };
  const summary = (status: string, priority: number) => [{ id: 'summary', type: 'CONTEXT_SUMMARY', status, payload, priority }];

  it("raises the danger scan's summary when the operator asks for a rebuild", async () => {
    queued = summary('PENDING', 100);
    expect(await enqueueContextSummary(payload)).toBe('summary');
    expect(backgroundJobs.updateQueuedPriority).toHaveBeenCalledTimes(1);
    expect(backgroundJobs.updateQueuedPriority).toHaveBeenCalledWith('summary', 'PENDING', 400);
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it('never lowers one, and writes nothing for the same lane', async () => {
    queued = summary('PENDING', 400);
    await enqueueContextSummary(payload, { lane: 'backfill' });
    await enqueueContextSummary(payload);
    expect(backgroundJobs.updateQueuedPriority).not.toHaveBeenCalled();
  });

  it('leaves a running job alone', async () => {
    const title = { chatId: 'c1', connectionProfileId: 'p', currentInterchange: 2 };
    queued = [{ id: 'title', type: 'TITLE_UPDATE', status: 'PROCESSING', payload: title, priority: 100 }];
    expect(await enqueueTitleUpdate(title)).toBe('title');
    expect(backgroundJobs.updateQueuedPriority).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', () => backgroundJobs.updateQueuedPriority.mockRejectedValue(new Error('disk full'))],
    ['finds the job claimed', () => backgroundJobs.updateQueuedPriority.mockResolvedValue(false)],
    ['is buffered in the job child', () => backgroundJobs.updateQueuedPriority.mockResolvedValue(undefined)],
  ])('queues no duplicate when the raise %s', async (_label, arrange) => {
    arrange();
    queued = summary('PENDING', 100);
    expect(await enqueueContextSummary(payload)).toBe('summary');
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });
});

describe('a rewritten line whose turn already has a job (#1009)', () => {
  const live = { chatId: 'c1', turnOpenerMessageId: 'u1', extractionAnchorMessageId: null, connectionProfileId: 'p' };
  const reread = { ...live, backfill: true, reread: { messageIds: ['a1'], reason: 'message-edit' as const } };
  const extraction = (id: string, status: string, payload: Record<string, unknown>, priority = 200) =>
    ({ id, type: 'MEMORY_EXTRACTION', status, payload, priority });

  it('takes the place of a waiting live job, in the lane that job had', async () => {
    queued = [extraction('waiting', 'PENDING', live)];
    expect(await enqueueMemoryExtraction(reread)).toBe('waiting');
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', reread);
    expect(backgroundJobs.updateQueuedPriority).not.toHaveBeenCalled();
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it.each([['live', live], ['whole', { ...live, backfill: true }]])('gets a job of its own beside a running %s one', async (_label, running) => {
    queued = [extraction('running', 'PROCESSING', running)];
    expect(await enqueueMemoryExtraction(reread)).toBe('job-123');
    expect(backgroundJobs.create).toHaveBeenCalledWith(expect.objectContaining({ payload: reread }));
  });

  // S7.P1: lines that joined a turn, whose own memories are to stay.
  it('a reread from given lines on joins a waiting reread and never a live job', async () => {
    const from = { ...live, backfill: true, reread: { messageIds: ['b2'], reason: 'message-cascade' as const, fromLinesOn: true } };
    queued = [extraction('waiting', 'PENDING', live)];
    expect(await enqueueMemoryExtraction(from)).toBe('job-123');
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();

    queued = [extraction('waiting', 'PENDING', live), extraction('whole', 'PENDING', reread, 100)];
    expect(await enqueueMemoryExtraction(from)).toBe('whole');
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenLastCalledWith('whole', 'PENDING', {
      ...from, reread: { messageIds: ['a1', 'b2'], reason: 'message-cascade' },
    });

    queued = [extraction('earlier', 'PENDING', { ...from, reread: { ...from.reread, messageIds: ['b1'] } }, 100)];
    expect(await enqueueMemoryExtraction(from)).toBe('earlier');
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenLastCalledWith('earlier', 'PENDING', {
      ...from, reread: { messageIds: ['b1', 'b2'], reason: 'message-cascade', fromLinesOn: true },
    });
  });

  it('no live job or backfill joins a reread from given lines on, which may read nothing', async () => {
    queued = [extraction('from', 'PENDING', { ...live, backfill: true, reread: { messageIds: ['gone'], reason: 'message-cascade', fromLinesOn: true } }, 100)];
    expect(await enqueueMemoryExtraction(live)).toBe('job-123');
    expect(await enqueueMemoryExtraction({ ...live, backfill: true })).toBe('job-123');
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
    expect(await enqueueMemoryExtraction(reread)).toBe('from');
  });

  it("a running reread's follow-up leaves a waiting live job alone and gets its own row", async () => {
    queued = [extraction('running', 'PROCESSING', reread, 100), extraction('waiting', 'PENDING', live)];
    // The job child's buffered write: it answers nothing, and may miss when the parent applies it.
    backgroundJobs.updateQueuedPayload.mockResolvedValue(undefined);
    expect(await enqueueMemoryExtraction(reread, { lane: 'backfill', maxAttempts: 2, skipDedupCheck: true })).toBe('job-123');
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
    expect(backgroundJobs.create).toHaveBeenCalledWith(expect.objectContaining({ payload: reread, priority: 100, maxAttempts: 2 }));
  });

  it('absorbs a live request while it waits, and keeps its whole reading', async () => {
    queued = [extraction('reread', 'PENDING', reread, 100)];
    expect(await enqueueMemoryExtraction(live)).toBe('reread');
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
    expect(backgroundJobs.updateQueuedPriority).toHaveBeenCalledWith('reread', 'PENDING', 200);
  });

  it('takes in a second rewrite, keeping the lines of both', async () => {
    queued = [extraction('reread', 'PENDING', reread, 100)];
    const second = { ...reread, reread: { messageIds: ['a1b'], reason: 'swipe-regenerate' as const } };
    expect(await enqueueMemoryExtraction(second)).toBe('reread');
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('reread', 'PENDING', {
      ...second, reread: { messageIds: ['a1', 'a1b'], reason: 'swipe-regenerate' },
    });
  });
});

describe('a turn that gets another line while its extraction runs (#956)', () => {
  const live = { chatId: 'c1', turnOpenerMessageId: 'u1', extractionAnchorMessageId: null, connectionProfileId: 'p' };
  const job = (id: string, status: string, overrides: Record<string, unknown> = {}) => ({
    id,
    type: 'MEMORY_EXTRACTION',
    status,
    payload: live as Record<string, unknown>,
    attempts: 1,
    maxAttempts: 3,
    createdAt: '2026-07-14T09:00:00.000Z',
    startedAt: '2026-07-14T09:00:01.000Z',
    scheduledAt: '2026-07-14T09:00:00.000Z',
    ...overrides,
  });

  it('gets a job of its own beside a running one, and is absorbed by a waiting one', async () => {
    queued = [job('running', 'PROCESSING')];
    expect(await enqueueMemoryExtraction(live)).toBe('job-123');
    queued.push(job('waiting', 'PENDING'));
    expect(await enqueueMemoryExtraction(live)).toBe('waiting');
    expect(backgroundJobs.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an anchored turn', { turnOpenerMessageId: null, extractionAnchorMessageId: 'a1' }],
    ['a backfill', { backfill: true }],
    ['a fold', { turnOpenerMessageId: null, pass: 'episode-fold' as const, cursor: 'm9' }],
  ])('%s is still absorbed by its running job', async (_label, overrides) => {
    const payload = { ...live, ...overrides };
    queued = [job('running', 'PROCESSING', { payload })];
    expect(await enqueueMemoryExtraction(payload)).toBe('running');
  });

  describe('how far the turn was read, once a later turn has moved the cursor', () => {
    it('is noted on the finished job, for an anchored turn too, and not when nothing was read', async () => {
      const mine = job('mine', 'PROCESSING');
      await recordTurnReadThrough(mine as any, ['u1', 'line-1']);
      expect(backgroundJobs.update).toHaveBeenCalledWith('mine', { payload: { ...live, readThroughMessageIds: ['u1', 'line-1'] } });

      backgroundJobs.update.mockClear();
      await recordTurnReadThrough(mine as any, []);
      expect(backgroundJobs.update).not.toHaveBeenCalled();
      await recordTurnReadThrough(job('anchored', 'PROCESSING', { payload: { ...live, extractionAnchorMessageId: 'a1' } }) as any, ['a1']);
      expect(backgroundJobs.update).toHaveBeenCalledWith('anchored', {
        payload: expect.objectContaining({ extractionAnchorMessageId: 'a1', readThroughMessageIds: ['a1'] }),
      });
    });

    it('is the furthest message still in the chat that a finished job of this turn noted', async () => {
      const chat = (...messages: Array<string | Record<string, unknown>>) =>
        mockGetRepositories.mockReturnValue({
          backgroundJobs,
          chats: { getMessages: jest.fn(async () => messages.map(m => ({ type: 'message', ...(typeof m === 'string' ? { id: m } : m) }))) },
        } as any);
      chat('u1', 'line-1', 'line-2', 'u2', 'line-9');
      const done = (id: string, completedAt: string, payload: Record<string, unknown>) =>
        job(id, 'COMPLETED', { completedAt, payload: { ...live, ...payload } });
      const mine = job('mine', 'PROCESSING');
      queued = [
        done('newer', '2026-07-14T09:03:00.000Z', { readThroughMessageIds: ['u1', 'line-1', 'line-2'] }),
        done('older', '2026-07-14T09:02:00.000Z', { readThroughMessageId: 'line-1' }),
        done('deferral', '2026-07-14T09:04:00.000Z', {}),
        done('later-turn', '2026-07-14T09:05:00.000Z', { turnOpenerMessageId: 'u2', readThroughMessageIds: ['u2', 'line-9'] }),
        mine,
      ];
      expect(await turnReadThrough(mine as any)).toBe('line-2');
      // The last line read was deleted (#1127): the one before it.
      chat('u1', 'line-1', 'line-3');
      expect(await turnReadThrough(mine as any)).toBe('line-1');
      // It was regenerated: the version that replaced it.
      chat('u1', { id: 'line-1', swipeGroupId: 's', swipeIndex: 0 }, { id: 'line-1b', swipeGroupId: 's', swipeIndex: 1 });
      expect(await turnReadThrough(mine as any)).toBe('line-1b');
      chat('line-3');
      expect(await turnReadThrough(mine as any)).toBeNull();
      // A row finished before 5.0.3 names only its last line.
      queued = [done('old', '2026-07-14T09:02:00.000Z', { readThroughMessageId: 'line-1' }), mine];
      chat('u1', 'line-1', 'line-2');
      expect(await turnReadThrough(mine as any)).toBe('line-1');
      queued = [mine];
      expect(await turnReadThrough(mine as any)).toBeNull();
      backgroundJobs.findAbsorbers.mockRejectedValueOnce(new Error('db gone'));
      expect(await turnReadThrough(mine as any)).toBeNull();
    });
  });

  describe('turnExtractionWaitUntil', () => {
    const mine = job('mine', 'PROCESSING', { createdAt: '2026-07-14T09:00:05.000Z', startedAt: '2026-07-14T09:00:06.000Z' });
    const wait = (others: typeof queued, self = mine) => {
      queued = [self, ...others];
      return turnExtractionWaitUntil(self as any);
    };

    it('waits for a job of the turn that started earlier, and not the other way round', async () => {
      const earlier = job('earlier', 'PROCESSING');
      expect((await wait([earlier]))!.getTime()).toBeGreaterThan(Date.now());
      expect(await wait([mine], earlier)).toBeNull();
    });

    it('orders running jobs by when they started, so a retried older job waits', async () => {
      const retried = job('retried', 'PROCESSING', { startedAt: '2026-07-14T09:05:00.000Z' });
      expect(await wait([retried])).toBeNull();
      expect(await wait([mine], retried)).not.toBeNull();
    });

    it('waits past the retry of an older failed job, but not for one out of attempts', async () => {
      const retryAt = new Date(Date.now() + 240_000).toISOString();
      expect((await wait([job('failed', 'FAILED', { scheduledAt: retryAt })]))!.getTime()).toBeGreaterThan(Date.parse(retryAt));
      expect(await wait([job('failed', 'FAILED', { attempts: 3 })])).toBeNull();
    });

    it('does not wait for itself, another turn, or a fold', async () => {
      expect(await wait([])).toBeNull();
      expect(await wait([job('other-turn', 'PROCESSING', { payload: { ...live, turnOpenerMessageId: 'u0' } })])).toBeNull();
      expect(await wait([job('fold', 'PROCESSING', { payload: { ...live, pass: 'episode-fold' } })])).toBeNull();
    });

    it('holds back a reread of a rewritten line behind any job of its turn (#1009)', async () => {
      const payload = { ...live, backfill: true, reread: { messageIds: ['a1'], reason: 'message-edit' } };
      const self = { ...mine, payload };
      expect(await wait([job('earlier', 'PROCESSING')], self)).not.toBeNull();
      expect(await wait([job('earlier', 'PROCESSING', { payload: { ...live, backfill: true } })], self)).not.toBeNull();
      expect(await wait([], self)).toBeNull();
    });

    it('holds back a greeting\'s anchored job and an unanchored one of its stretch (#1130), and two speakers\'', async () => {
      const greeting = { ...live, turnOpenerMessageId: null };
      const anchored = (id: string) => ({ ...greeting, extractionAnchorMessageId: id });
      const reread = { ...greeting, backfill: true, reread: { messageIds: ['a1'], reason: 'message-edit' } };
      const waits = async (theirs: Record<string, unknown>, own: Record<string, unknown>) =>
        (await wait([job('earlier', 'PROCESSING', { payload: theirs })], { ...mine, payload: own as any })) !== null;
      expect(await waits(anchored('a1'), reread)).toBe(true);
      expect(await waits(reread, anchored('a2'))).toBe(true);
      expect(await waits(greeting, anchored('a2'))).toBe(true);
      expect(await waits(anchored('a1'), greeting)).toBe(true);
      expect(await waits(anchored('a1'), anchored('a2'))).toBe(true);
      expect(await waits({ ...reread, extractionAnchorMessageId: 'a1' }, anchored('a2'))).toBe(false);
      expect(await waits({ ...greeting, backfill: true }, anchored('a2'))).toBe(false);
      expect(await waits(live, anchored('a2'))).toBe(false);
    });

    it('never holds back a backfill, and runs when the queue cannot be read', async () => {
      const payload = { ...live, backfill: true };
      expect(await wait([job('earlier', 'PROCESSING', { payload })], { ...mine, payload })).toBeNull();
      backgroundJobs.findAbsorbers.mockRejectedValueOnce(new Error('db gone'));
      expect(await wait([job('earlier', 'PROCESSING')])).toBeNull();
    });
  });
});

describe('enqueueStoryBackgroundGeneration (#681)', () => {
  const plain = { chatId: 'c1', imageProfileId: 'img-1', characterIds: ['char-1'] };
  const forced = { ...plain, forceUncensored: true, excludeImageProfileIds: ['desk-d'] };

  it('a "Try uncensored" request is never absorbed by an ordinary pending job', async () => {
    queued = [{ id: 'ordinary', type: 'STORY_BACKGROUND_GENERATION', status: 'PENDING', payload: plain }];
    const result = await enqueueStoryBackgroundGeneration(forced);
    expect(result).toEqual({ jobId: 'job-123', isNew: true });
    expect(backgroundJobs.create).toHaveBeenCalledWith(expect.objectContaining({
      type: 'STORY_BACKGROUND_GENERATION',
      payload: expect.objectContaining({ forceUncensored: true, excludeImageProfileIds: ['desk-d'] }),
    }));
  });

  it('a pending job of the same kind still absorbs the request', async () => {
    queued = [
      { id: 'ordinary', type: 'STORY_BACKGROUND_GENERATION', status: 'PENDING', payload: plain },
      { id: 'forced', type: 'STORY_BACKGROUND_GENERATION', status: 'PENDING', payload: forced },
    ];
    expect(await enqueueStoryBackgroundGeneration(plain)).toEqual({ jobId: 'ordinary', isNew: false });
    expect(await enqueueStoryBackgroundGeneration(forced)).toEqual({ jobId: 'forced', isNew: false });
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });
});

describe('a request merged into a waiting job keeps what it asked for (L071)', () => {
  const waitingJob = (type: string, payload: Record<string, unknown>) => {
    queued = [{ id: 'waiting', type, status: 'PENDING', payload, priority: 400 }];
  };

  it('a full archive refresh makes a waiting plain render a full one', async () => {
    waitingJob('CONVERSATION_RENDER', { chatId: 'c1' });
    const result = await enqueueConversationRender({ chatId: 'c1', fullReembed: true }, { lane: 'backfill' });
    expect(result).toEqual({ jobId: 'waiting', isNew: false });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', { chatId: 'c1', fullReembed: true });
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it('gets a job of its own when the plain render was claimed meanwhile', async () => {
    waitingJob('CONVERSATION_RENDER', { chatId: 'c1' });
    backgroundJobs.updateQueuedPayload.mockResolvedValueOnce(false);
    const result = await enqueueConversationRender({ chatId: 'c1', fullReembed: true });
    expect(result).toEqual({ jobId: 'job-123', isNew: true });
    expect(backgroundJobs.create).toHaveBeenCalledWith(expect.objectContaining({
      payload: { chatId: 'c1', fullReembed: true },
    }));
  });

  it('a plain render never makes a waiting full one plain, and equal ones write nothing', async () => {
    waitingJob('CONVERSATION_RENDER', { chatId: 'c1', fullReembed: true });
    expect((await enqueueConversationRender({ chatId: 'c1' })).jobId).toBe('waiting');
    expect((await enqueueConversationRender({ chatId: 'c1', fullReembed: true })).jobId).toBe('waiting');
    waitingJob('CONVERSATION_RENDER', { chatId: 'c1' });
    expect((await enqueueConversationRender({ chatId: 'c1', fullReembed: false })).jobId).toBe('waiting');
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  const backdrop = { chatId: 'c1', imageProfileId: 'img-1', characterIds: ['a', 'b'], sceneContext: 'The Pier', projectId: null };

  it.each([
    ['image profile', { imageProfileId: 'img-2' }],
    ['cast', { characterIds: ['a'] }],
    ['scene', { sceneContext: 'The Lighthouse' }],
    ['project', { projectId: 'p1' }],
  ])('a waiting backdrop takes the newer request\'s %s', async (_what, change) => {
    waitingJob('STORY_BACKGROUND_GENERATION', backdrop);
    const incoming = { ...backdrop, ...change };
    expect(await enqueueStoryBackgroundGeneration(incoming)).toEqual({ jobId: 'waiting', isNew: false });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', incoming);
  });

  it('the same backdrop writes nothing, whatever the order of its cast', async () => {
    waitingJob('STORY_BACKGROUND_GENERATION', backdrop);
    const { projectId: _none, ...rest } = backdrop;
    await enqueueStoryBackgroundGeneration({ ...rest, characterIds: ['b', 'a'] });
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
  });

  it('a second "Try uncensored" excludes the painters both presses named', async () => {
    waitingJob('STORY_BACKGROUND_GENERATION', { ...backdrop, forceUncensored: true, excludeImageProfileIds: ['x'] });
    await enqueueStoryBackgroundGeneration({ ...backdrop, forceUncensored: true, excludeImageProfileIds: ['y'] });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', {
      ...backdrop, forceUncensored: true, excludeImageProfileIds: ['x', 'y'],
    });
    // One that names no more than the waiting job already excludes changes nothing.
    backgroundJobs.updateQueuedPayload.mockClear();
    waitingJob('STORY_BACKGROUND_GENERATION', { ...backdrop, forceUncensored: true, excludeImageProfileIds: ['x', 'y'] });
    await enqueueStoryBackgroundGeneration({ ...backdrop, forceUncensored: true, excludeImageProfileIds: ['y'] });
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
  });

  it('a second "Try uncensored" after the chat changed painters still excludes the first one (L363)', async () => {
    const forced = { ...backdrop, forceUncensored: true, imageProfileId: 'painter-a', excludeImageProfileIds: ['x'] };
    waitingJob('STORY_BACKGROUND_GENERATION', forced);
    await enqueueStoryBackgroundGeneration({ ...forced, imageProfileId: 'painter-b' });
    const merged = { ...forced, imageProfileId: 'painter-b', excludeImageProfileIds: ['x', 'painter-a'] };
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', merged);

    // The same press again, before or after the merge, changes nothing.
    backgroundJobs.updateQueuedPayload.mockClear();
    waitingJob('STORY_BACKGROUND_GENERATION', merged);
    await enqueueStoryBackgroundGeneration({ ...forced, imageProfileId: 'painter-b' });
    waitingJob('STORY_BACKGROUND_GENERATION', { ...forced, excludeImageProfileIds: undefined });
    await enqueueStoryBackgroundGeneration({ ...forced, excludeImageProfileIds: undefined });
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
  });

  it('an ordinary backdrop excludes nobody when its painter changes (L363)', async () => {
    waitingJob('STORY_BACKGROUND_GENERATION', backdrop);
    await enqueueStoryBackgroundGeneration({ ...backdrop, imageProfileId: 'painter-b' });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenCalledWith('waiting', 'PENDING', { ...backdrop, imageProfileId: 'painter-b' });
  });

  it('a waiting scene tracker takes the newer cast and profile', async () => {
    const tracked = { chatId: 'c1', characterIds: ['a', 'b'], connectionProfileId: 'p1' };
    waitingJob('SCENE_STATE_TRACKING', tracked);
    await enqueueSceneStateTracking({ ...tracked, characterIds: ['b', 'a'] });
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
    await enqueueSceneStateTracking({ ...tracked, characterIds: ['a', 'b', 'c'] });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenLastCalledWith('waiting', 'PENDING', { ...tracked, characterIds: ['a', 'b', 'c'] });
    await enqueueSceneStateTracking({ ...tracked, connectionProfileId: 'p2' });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenLastCalledWith('waiting', 'PENDING', { ...tracked, connectionProfileId: 'p2' });
  });

  it('a waiting danger check or summary takes the newer connection profile', async () => {
    waitingJob('CHAT_DANGER_CLASSIFICATION', { chatId: 'c1', connectionProfileId: 'p1' });
    await enqueueChatDangerClassification({ chatId: 'c1', connectionProfileId: 'p1' });
    expect(backgroundJobs.updateQueuedPayload).not.toHaveBeenCalled();
    await enqueueChatDangerClassification({ chatId: 'c1', connectionProfileId: 'p2' });
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenLastCalledWith('waiting', 'PENDING', { chatId: 'c1', connectionProfileId: 'p2' });

    waitingJob('CONTEXT_SUMMARY', { chatId: 'c1', connectionProfileId: 'p1', forceRegenerate: false });
    expect(await enqueueContextSummary({ chatId: 'c1', connectionProfileId: 'p2' })).toBe('waiting');
    expect(backgroundJobs.updateQueuedPayload).toHaveBeenLastCalledWith('waiting', 'PENDING', { chatId: 'c1', connectionProfileId: 'p2' });
  });
});

describe('enqueueDeduped (refactor 4.13 §5.3)', () => {
  const rule = (absorbs: 'pending' | 'active') => ({
    key: (p: { chatId: string }) => p.chatId,
    absorbs,
    scope: 'chatId' as const,
    label: 'Test',
  });

  it("'pending' reuses a queued job but not a running one", async () => {
    queued = [{ id: 'running', type: 'TITLE_UPDATE', status: 'PROCESSING', payload: { chatId: 'c1' } }];
    const fresh = await enqueueDeduped('TITLE_UPDATE', { chatId: 'c1' }, rule('pending'));
    expect(fresh).toEqual({ jobId: 'job-123', isNew: true });
    expect(backgroundJobs.findAbsorbers).toHaveBeenCalledWith('TITLE_UPDATE', ['PENDING'], {
      payloadField: 'chatId', payloadValue: 'c1',
    });

    queued.push({ id: 'waiting', type: 'TITLE_UPDATE', status: 'PENDING', payload: { chatId: 'c1' } });
    const reused = await enqueueDeduped('TITLE_UPDATE', { chatId: 'c1' }, rule('pending'));
    expect(reused).toEqual({ jobId: 'waiting', isNew: false });
  });

  it("'active' lets a running job absorb the request", async () => {
    queued = [{ id: 'running', type: 'TITLE_UPDATE', status: 'PROCESSING', payload: { chatId: 'c1' } }];
    const result = await enqueueDeduped('TITLE_UPDATE', { chatId: 'c1' }, rule('active'));
    expect(result).toEqual({ jobId: 'running', isNew: false });
    expect(backgroundJobs.create).not.toHaveBeenCalled();
  });

  it('compares keys, not just type', async () => {
    queued = [{ id: 'other', type: 'TITLE_UPDATE', status: 'PENDING', payload: { chatId: 'c2' } }];
    const result = await enqueueDeduped('TITLE_UPDATE', { chatId: 'c1' }, rule('active'));
    expect(result.isNew).toBe(true);
  });

  it('enqueues anyway when the queue cannot be read', async () => {
    backgroundJobs.findAbsorbers.mockRejectedValueOnce(new Error('db gone'));
    const result = await enqueueDeduped('TITLE_UPDATE', { chatId: 'c1' }, rule('active'));
    expect(result.isNew).toBe(true);
  });

  it('skipDedupCheck skips the read', async () => {
    await enqueueDeduped('TITLE_UPDATE', { chatId: 'c1' }, rule('active'), { skipDedupCheck: true });
    expect(backgroundJobs.findAbsorbers).not.toHaveBeenCalled();
  });

  it('handlers that read state when they run do not absorb into a running job', async () => {
    queued = [
      { id: 'scene-running', type: 'SCENE_STATE_TRACKING', status: 'PROCESSING', payload: { chatId: 'c1' } },
      { id: 'embed-running', type: 'EMBEDDING_GENERATE', status: 'PROCESSING', payload: { entityId: 'e1' } },
    ];
    expect((await enqueueSceneStateTracking({ chatId: 'c1' } as any)).isNew).toBe(true);
    // A memory, a conversation chunk and a help doc are rewritten in place,
    // so a running job may have read the text before the change.
    for (const entityType of ['MEMORY', 'CONVERSATION_CHUNK', 'HELP_DOC'] as const) {
      expect((await enqueueEmbeddingGenerate({ entityId: 'e1', entityType, profileId: 'p' })).isNew).toBe(true);
    }
  });

  it("a document-store chunk's running embedding job absorbs a second request for it", async () => {
    // A chunk's text never changes under its id, so the running job is
    // embedding exactly what the second request asks for.
    queued = [
      { id: 'embed-running', type: 'EMBEDDING_GENERATE', status: 'PROCESSING', payload: { entityType: 'MOUNT_CHUNK', entityId: 'chunk-1', profileId: 'p' } },
    ];
    const result = await enqueueEmbeddingGenerate({ entityType: 'MOUNT_CHUNK', entityId: 'chunk-1', profileId: 'p' });
    expect(result).toEqual({ jobId: 'embed-running', isNew: false });
    expect(backgroundJobs.create).not.toHaveBeenCalled();
    expect(backgroundJobs.findAbsorbers).toHaveBeenCalledWith('EMBEDDING_GENERATE', ['PENDING', 'PROCESSING'], {
      payloadField: 'entityId', payloadValue: 'chunk-1',
    });

    // Another chunk's running job stands for nothing but its own chunk.
    expect((await enqueueEmbeddingGenerate({ entityType: 'MOUNT_CHUNK', entityId: 'chunk-2', profileId: 'p' })).isNew).toBe(true);
  });

  it('the embedding batch skips by the same rule as the single enqueue', async () => {
    queued = [
      { id: 'j1', type: 'EMBEDDING_GENERATE', status: 'PROCESSING', payload: { entityType: 'MOUNT_CHUNK', entityId: 'chunk-running', profileId: 'p' } },
      { id: 'j2', type: 'EMBEDDING_GENERATE', status: 'PENDING', payload: { entityType: 'MOUNT_CHUNK', entityId: 'chunk-queued', profileId: 'p' } },
      { id: 'j3', type: 'EMBEDDING_GENERATE', status: 'PROCESSING', payload: { entityType: 'MEMORY', entityId: 'memory-running', profileId: 'p' } },
      { id: 'j4', type: 'EMBEDDING_GENERATE', status: 'PENDING', payload: { entityType: 'MEMORY', entityId: 'memory-queued', profileId: 'p' } },
    ];
    const payloads = [
      { entityType: 'MOUNT_CHUNK' as const, entityId: 'chunk-running', profileId: 'p' },
      { entityType: 'MOUNT_CHUNK' as const, entityId: 'chunk-queued', profileId: 'p' },
      { entityType: 'MOUNT_CHUNK' as const, entityId: 'chunk-new', profileId: 'p' },
      { entityType: 'MEMORY' as const, entityId: 'memory-running', profileId: 'p' },
      { entityType: 'MEMORY' as const, entityId: 'memory-queued', profileId: 'p' },
    ];

    await enqueueEmbeddingGenerateMany(payloads);

    const inserted = backgroundJobs.createBatch.mock.calls[0][0].map((row: { payload: { entityId: string } }) => row.payload.entityId);
    // The running memory job may have read the old text, so the memory is
    // queued again; the running chunk job stands for its chunk.
    expect(inserted).toEqual(['chunk-new', 'memory-running']);
  });

  it('an embedding batch with no document-store chunk reads queued jobs only', async () => {
    await enqueueEmbeddingGenerateMany([{ entityType: 'MEMORY', entityId: 'm1', profileId: 'p' }]);
    expect(backgroundJobs.findAbsorbers).toHaveBeenCalledWith('EMBEDDING_GENERATE', ['PENDING'], { payloadField: 'entityId', payloadValues: ['m1'] });
  });

  it('a title update at the same checkpoint is absorbed by the running job', async () => {
    queued = [{ id: 'title-running', type: 'TITLE_UPDATE', status: 'PROCESSING', payload: { chatId: 'c1' } }];
    expect(await enqueueTitleUpdate({ chatId: 'c1', connectionProfileId: 'p' } as any)).toBe('title-running');
  });
});

describe('lanes: every enqueue stamps the priority job-lanes.ts gives it', () => {
  const chat = { chatId: 'chat-1', connectionProfileId: 'profile-1' };
  const q = queueService as unknown as Record<string, (...args: any[]) => Promise<unknown>>;

  const cases: Array<[label: string, priority: number, run: () => Promise<unknown>]> = [
    ['TITLE_UPDATE', 400, () => q.enqueueTitleUpdate({ ...chat, currentInterchange: 3 })],
    ['SCENE_STATE_TRACKING', 400, () => q.enqueueSceneStateTracking({ ...chat, characterIds: [] })],
    ['CONTEXT_SUMMARY', 400, () => q.enqueueContextSummary(chat)],
    ['CHAT_DANGER_CLASSIFICATION', 400, () => q.enqueueChatDangerClassification(chat)],
    ['STORY_BACKGROUND_GENERATION', 400, () => q.enqueueStoryBackgroundGeneration({ chatId: 'chat-1', imageProfileId: 'i', characterIds: [] })],
    ['CHARACTER_AVATAR_GENERATION', 400, () => q.enqueueCharacterAvatarGeneration({ chatId: 'chat-1', characterId: 'c', imageProfileId: 'i' })],
    ['WARDROBE_ITEM_IMAGE_GENERATION', 400, () => q.enqueueWardrobeItemImageGeneration({ chatId: 'chat-1', characterId: 'c', itemId: 'w' })],
    ['WARDROBE_OUTFIT_ANNOUNCEMENT', 400, () => q.enqueueWardrobeOutfitAnnouncement({ chatId: 'chat-1', characterId: 'c' })],
    ['AUTONOMOUS_ROOM_SCHEDULE_TICK', 400, () => q.enqueueAutonomousRoomScheduleTick()],
    ['CONVERSATION_RENDER', 300, () => q.enqueueConversationRender({ chatId: 'chat-1' })],
    ['EMBEDDING_GENERATE conversation chunk', 300, () => q.enqueueEmbeddingGenerate({ entityType: 'CONVERSATION_CHUNK', entityId: 'e', profileId: 'p' })],
    ['EMBEDDING_GENERATE mount chunk', 300, () => q.enqueueEmbeddingGenerate({ entityType: 'MOUNT_CHUNK', entityId: 'e', profileId: 'p' })],
    ['EMBEDDING_GENERATE help doc', 300, () => q.enqueueEmbeddingGenerate({ entityType: 'HELP_DOC', entityId: 'e', profileId: 'p' })],
    ['EMBEDDING_GENERATE memory', 100, () => q.enqueueEmbeddingGenerate({ entityType: 'MEMORY', entityId: 'e', profileId: 'p' })],
    ['EMBEDDING_REFIT', 300, () => q.enqueueEmbeddingRefit({ profileId: 'p' })],
    ['EMBEDDING_REINDEX_ALL', 300, () => q.enqueueEmbeddingReindexAll({ profileId: 'p' })],
    ['EMBEDDING_REAPPLY_PROFILE', 300, () => q.enqueueEmbeddingReapplyProfile({ profileId: 'p' })],
    ['AUTONOMOUS_ROOM_TURN', 200, () => q.enqueueAutonomousRoomTurn({ chatId: 'chat-1', runId: 'r' })],
    ['MEMORY_EXTRACTION live turn', 200, () => q.enqueueMemoryExtraction({ ...chat, turnOpenerMessageId: 'm' })],
    ['MEMORY_EXTRACTION backfill', 100, () => q.enqueueMemoryExtraction({ ...chat, turnOpenerMessageId: 'm', backfill: true })],
    ['MEMORY_EXTRACTION fold catch-up', 100, () => q.enqueueMemoryExtraction({ ...chat, turnOpenerMessageId: null, pass: 'other-fold' })],
    ['CARINA_MEMORY_EXTRACTION', 200, () => q.enqueueCarinaMemoryExtraction({ ...chat, carinaMessageId: 'm', answererId: 'a' })],
    ['DISGUISE_REVEAL_MEMORIES', 200, () => q.enqueueDisguiseRevealMemories({ chatId: 'chat-1', wearerId: 'w', text: 't', learnerIds: ['c'] })],
    ['ESTABLISHED_FACT_MEMORIES', 200, () => q.enqueueEstablishedFactMemories({ chatId: 'chat-1', messageId: 'm' })],
    ['MEMORY_REGENERATE_CHAT', 100, () => q.enqueueMemoryRegenerateChat(chat)],
    ['MEMORY_REGENERATE_ALL', 100, () => q.enqueueMemoryRegenerateAll({ standardProfileId: 'p', dangerousProfileId: 'p' })],
    ['MEMORY_MAINTENANCE manual', 100, () => q.enqueueMemoryMaintenance({ characterId: 'c', reason: 'manual' })],
    ['REGENERATE_CONVERSATION_SUMMARIES', 100, () => q.enqueueRegenerateConversationSummaries()],
    ['CHARACTER_HEADSHOULDERS_BACKFILL', 100, () => q.enqueueCharacterHeadShouldersBackfill({ characterId: 'c' })],
    ['LLM_LOG_CLEANUP', 100, () => q.enqueueLLMLogCleanup({ userId: 'u' })],
  ];

  it.each(cases)('%s → %d', async (_label, priority, run) => {
    await run();
    expect(backgroundJobs.create).toHaveBeenCalledTimes(1);
    expect(backgroundJobs.create.mock.calls[0][0].priority).toBe(priority);
  });

  it('a lane override wins over the default', async () => {
    await enqueueTitleUpdate({ ...chat, currentInterchange: 3 }, { lane: 'backfill' });
    expect(backgroundJobs.create.mock.calls[0][0].priority).toBe(100);
  });

  it('newJobRow owns the whole row shape', () => {
    const scheduledAt = new Date('2026-01-01T00:00:00.000Z');
    expect(newJobRow('TITLE_UPDATE', { chatId: 'c' }, { maxAttempts: 2, scheduledAt })).toEqual({
      type: 'TITLE_UPDATE',
      status: 'PENDING',
      payload: { chatId: 'c' },
      priority: 400,
      attempts: 0,
      maxAttempts: 2,
      lastError: null,
      scheduledAt: scheduledAt.toISOString(),
      startedAt: null,
      completedAt: null,
    });
  });

  it('an embedding batch whose queued-job read fails enqueues every entity rather than throwing', async () => {
    backgroundJobs.findAbsorbers.mockRejectedValueOnce(new Error('database is locked'));
    const payloads = [
      { entityType: 'MEMORY' as const, entityId: 'm1', profileId: 'p' },
      { entityType: 'MEMORY' as const, entityId: 'm2', profileId: 'p' },
    ];

    await expect(enqueueEmbeddingGenerateMany(payloads)).resolves.toEqual(['job-1', 'job-2']);
    expect(backgroundJobs.createBatch.mock.calls[0][0]).toHaveLength(2);
  });

  it('the batch paths insert what newJobRow builds', async () => {
    const scheduledAt = new Date('2026-01-01T00:00:00.000Z');

    const embedPayloads = [
      { entityType: 'MEMORY' as const, entityId: 'm1', profileId: 'p' },
      { entityType: 'MOUNT_CHUNK' as const, entityId: 'c1', profileId: 'p' },
    ];
    await enqueueEmbeddingGenerateMany(embedPayloads, { scheduledAt });
    expect(backgroundJobs.createBatch.mock.calls[0][0]).toEqual(
      embedPayloads.map(p => newJobRow('EMBEDDING_GENERATE', p, { scheduledAt }))
    );
    expect(backgroundJobs.createBatch.mock.calls[0][0].map((r: { priority: number }) => r.priority)).toEqual([100, 300]);

    await enqueueMemoryExtractionBatch('chat-1', 'profile-1', ['m1'], { scheduledAt });
    expect(backgroundJobs.createBatch.mock.calls[1][0]).toEqual([
      newJobRow('MEMORY_EXTRACTION', {
        chatId: 'chat-1',
        turnOpenerMessageId: 'm1',
        extractionAnchorMessageId: null,
        connectionProfileId: 'profile-1',
        backfill: true,
      }, { scheduledAt }),
    ]);
    expect(backgroundJobs.createBatch.mock.calls[1][0][0].priority).toBe(100);
  });
});

describe('normalizeJobPriorities', () => {
  it('re-ranks each off-lane row to its default lane, one write per lane, and skips unknown types', async () => {
    const repo = backgroundJobs as unknown as Record<string, jest.Mock>;
    repo.findQueuedOffLane = jest.fn().mockResolvedValue([
      { id: 'title', type: 'TITLE_UPDATE', payload: { chatId: 'c' } },
      { id: 'bg', type: 'STORY_BACKGROUND_GENERATION', payload: {} },
      { id: 'turn', type: 'AUTONOMOUS_ROOM_TURN', payload: {} },
      { id: 'live', type: 'MEMORY_EXTRACTION', payload: {} },
      { id: 'old-fold', type: 'MEMORY_EXTRACTION', payload: { foldOtherCatchup: true } },
      { id: 'emb', type: 'EMBEDDING_GENERATE', payload: {} },
      { id: 'gone', type: 'A_RETIRED_TYPE', payload: {} },
    ]);
    repo.setPriorityForIds = jest.fn(async (ids: string[]) => ids.length);

    expect(await normalizeJobPriorities()).toBe(6);

    expect(repo.findQueuedOffLane).toHaveBeenCalledWith([400, 300, 200, 100]);
    expect(repo.setPriorityForIds).toHaveBeenCalledTimes(3);
    expect(repo.setPriorityForIds).toHaveBeenCalledWith(['title', 'bg'], 400);
    expect(repo.setPriorityForIds).toHaveBeenCalledWith(['turn', 'live'], 200);
    expect(repo.setPriorityForIds).toHaveBeenCalledWith(['old-fold', 'emb'], 100);
  });

  it('does no write when nothing is off-lane', async () => {
    const repo = backgroundJobs as unknown as Record<string, jest.Mock>;
    repo.findQueuedOffLane = jest.fn().mockResolvedValue([]);
    repo.setPriorityForIds = jest.fn();

    expect(await normalizeJobPriorities()).toBe(0);
    expect(repo.setPriorityForIds).not.toHaveBeenCalled();
  });
});
