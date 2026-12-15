import {
  enqueueJob,
  newJobRow,
  normalizeJobPriorities,
  enqueueEmbeddingGenerateMany,
  enqueueMemoryExtraction,
  enqueueMemoryExtractionBatch,
  enqueueCharacterAvatarGeneration,
  enqueueDeduped,
  enqueueEmbeddingGenerate,
  enqueueSceneStateTracking,
  enqueueTitleUpdate,
  enqueueStoryBackgroundGeneration,
  getJobStatus,
  getQueueStats,
  cancelJob,
  getPendingJobsForChat,
  cleanupFinishedJobs,
  releaseHeldAvatarRefreshes,
  cancelHeldAvatarRefreshes,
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
  cleanupOldJobsByStatus: jest.Mock;
};

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockEnsureProcessorRunning = ensureProcessorRunning as jest.MockedFunction<typeof ensureProcessorRunning>;

let backgroundJobs: MockBackgroundJobRepo;
/** The queue `findAbsorbers` reads: filtered by type and status, as the repository does. */
let queued: Array<{ id: string; type: string; status: string; payload: Record<string, unknown>; scheduledAt?: string }>;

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

  it('cancels held refreshes when the chat is deleted', async () => {
    queued = [heldJob('held-a', 'char-a'), { ...heldJob('released', 'char-b'), status: 'PENDING' }];
    expect(await cancelHeldAvatarRefreshes('chat-1')).toBe(1);
    expect(backgroundJobs.cancel).toHaveBeenCalledWith('held-a');
    expect(backgroundJobs.cancel).toHaveBeenCalledTimes(1);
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
    expect(backgroundJobs.findAbsorbers).toHaveBeenCalledWith('EMBEDDING_GENERATE', ['PENDING']);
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
