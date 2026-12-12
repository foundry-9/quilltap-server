/**
 * The job child's read-after-write warning keeps its meaning (#647).
 *
 * Three reads tripped "Read after buffered write on same table" on every chat
 * turn. Each is pinned here, run through the real code that makes it:
 *
 *   - `conversationChunks.findByInterchangeIndex` (`CONVERSATION_RENDER`): the
 *     handler reads every chunk before it upserts any, so no read follows a
 *     chunk write. The read itself is not exempt: after an upsert it warns.
 *   - `backgroundJobs.findAbsorbers` (every deduped enqueue): answered through
 *     the queued-job overlay, so an enqueue sees a job this job already
 *     enqueued, and the buffered creates no longer warn.
 *   - `chats.findById` in `TITLE_UPDATE` (`applyAutoTitle`'s re-read): listed in
 *     READ_AFTER_WRITE_EXEMPTIONS against the title event's `chats.addMessage`.
 *     The same read in another job type, or after another chat write, warns.
 */

jest.mock('@/lib/database/repositories', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

// The code under test reaches the repositories through the factory; in the
// child that is the proxy.
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/scriptorium/render-chat', () => ({
  renderChatConversation: jest.fn(),
}));

jest.mock('@/lib/background-jobs/processor', () => ({
  ensureProcessorRunning: jest.fn(),
}));

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}));

jest.mock('@/lib/image-gen/profile-resolution', () => ({
  resolveImageProfileForChat: jest.fn(async () => null),
}));

import { getRepositories as mockedRealRepositories } from '@/lib/database/repositories';
import { getRepositories as mockedFactoryRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { renderChatConversation } from '@/lib/scriptorium/render-chat';
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleConversationRender } from '@/lib/background-jobs/handlers/conversation-render';
import { enqueueEmbeddingGenerate } from '@/lib/background-jobs/queue-service';
import { applyAutoTitle } from '@/lib/chat/auto-title';
import { createMemoryExtractionEvent, createTitleGenerationEvent } from '@/lib/services/system-events.service';
import type { BackgroundJob } from '@/lib/schemas/types';

const mockedRepoSource = mockedRealRepositories as jest.MockedFunction<typeof mockedRealRepositories>;
const mockedFactory = mockedFactoryRepositories as jest.MockedFunction<typeof mockedFactoryRepositories>;
const mockedRender = renderChatConversation as jest.MockedFunction<typeof renderChatConversation>;
const warn = logger.warn as jest.Mock;

const CHAT_ID = 'chat-1';

function readAfterWriteWarnings(): Array<Record<string, unknown>> {
  return warn.mock.calls
    .filter(([message]) => typeof message === 'string' && message.includes('read-your-writes'))
    .map(([, context]) => context as Record<string, unknown>);
}

function storedJob(overrides: Partial<BackgroundJob>): BackgroundJob {
  return {
    id: 'stored-job',
    type: 'EMBEDDING_GENERATE',
    status: 'PENDING',
    payload: {},
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    scheduledAt: '2026-12-01T00:00:00.000Z',
    startedAt: null,
    completedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  } as BackgroundJob;
}

function realRepos(options: { queued?: BackgroundJob[] } = {}) {
  return {
    chats: {
      findById: jest.fn(async (id: string) => ({
        id,
        title: 'A Quiet Evening',
        isManuallyRenamed: false,
        chatType: 'salon',
        participants: [],
        projectId: null,
      })),
      addMessage: jest.fn(),
      addCallUsage: jest.fn(),
      update: jest.fn(),
    },
    conversationChunks: {
      findByInterchangeIndex: jest.fn(async () => null),
      upsert: jest.fn(),
    },
    embeddingProfiles: {
      findAll: jest.fn(async () => [{ id: 'profile-1', isDefault: true }]),
    },
    backgroundJobs: {
      findAbsorbers: jest.fn(async () => options.queued ?? []),
      create: jest.fn(),
      cancel: jest.fn(),
    },
  };
}

function install(repos: ReturnType<typeof realRepos>) {
  mockedRepoSource.mockReturnValue(repos as never);
  mockedFactory.mockImplementation(() => getChildRepositoriesProxy());
}

beforeEach(() => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  process.env.QUILLTAP_JOB_CHILD = '1';
});

afterAll(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
});

describe('conversationChunks.findByInterchangeIndex (CONVERSATION_RENDER)', () => {
  it('a render of several interchanges reads before it writes, so nothing warns', async () => {
    const repos = realRepos();
    install(repos);
    mockedRender.mockResolvedValue({
      markdown: '# chat',
      interchanges: [
        { index: 0, content: 'first', participantNames: ['Ada'], messageIds: ['m1'] },
        { index: 1, content: 'second', participantNames: ['Ada'], messageIds: ['m2'] },
        { index: 2, content: 'third', participantNames: ['Ada'], messageIds: ['m3'] },
      ],
    } as never);

    const methods = await runWithJobScope('job-render', async () => {
      await handleConversationRender({ id: 'job-render', type: 'CONVERSATION_RENDER', priority: 0, payload: { chatId: CHAT_ID } } as never);
      return flushPendingWrites().map((write) => write.method);
    }, 'CONVERSATION_RENDER');

    expect(repos.conversationChunks.findByInterchangeIndex).toHaveBeenCalledTimes(3);
    // Every chunk upserted, and one embedding job per chunk enqueued through
    // the deduped enqueue, whose absorber read follows the first create.
    expect(methods.filter((m) => m === 'conversationChunks.upsert')).toHaveLength(3);
    expect(methods.filter((m) => m === 'backgroundJobs.create')).toHaveLength(3);
    expect(repos.backgroundJobs.findAbsorbers).toHaveBeenCalledTimes(3);
    expect(readAfterWriteWarnings()).toEqual([]);
  });

  it('is not exempt: the read after an upsert still warns', async () => {
    install(realRepos());

    await runWithJobScope('job-render-reordered', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.conversationChunks.upsert({ chatId: CHAT_ID, interchangeIndex: 0, content: 'x', participantNames: [], messageIds: [] } as never);
      await repos.conversationChunks.findByInterchangeIndex(CHAT_ID, 1);
      flushPendingWrites();
    }, 'CONVERSATION_RENDER');

    expect(readAfterWriteWarnings()).toEqual([
      expect.objectContaining({
        jobId: 'job-render-reordered',
        jobType: 'CONVERSATION_RENDER',
        readMethod: 'conversationChunks.findByInterchangeIndex',
      }),
    ]);
  });
});

describe('backgroundJobs.findAbsorbers (the queued-job overlay)', () => {
  it('a second enqueue of the same entity in one job is absorbed by the first, without a warning', async () => {
    const repos = realRepos();
    install(repos);

    const results = await runWithJobScope('job-enqueue-twice', async () => {
      const first = await enqueueEmbeddingGenerate({ entityType: 'CONVERSATION_CHUNK', entityId: 'chunk-1', chatId: CHAT_ID, profileId: 'profile-1' });
      const second = await enqueueEmbeddingGenerate({ entityType: 'CONVERSATION_CHUNK', entityId: 'chunk-1', chatId: CHAT_ID, profileId: 'profile-1' });
      const other = await enqueueEmbeddingGenerate({ entityType: 'CONVERSATION_CHUNK', entityId: 'chunk-2', chatId: CHAT_ID, profileId: 'profile-1' });
      const writes = flushPendingWrites();
      return { first, second, other, writes };
    }, 'CONVERSATION_RENDER');

    expect(results.first.isNew).toBe(true);
    expect(results.second).toEqual({ jobId: results.first.jobId, isNew: false });
    expect(results.other.isNew).toBe(true);
    expect(results.other.jobId).not.toBe(results.first.jobId);
    // The parent creates the absorbing job under the id the second enqueue got.
    const creates = results.writes.filter((write) => write.method === 'backgroundJobs.create');
    expect(creates).toHaveLength(2);
    expect((creates[0].args[1] as { id: string }).id).toBe(results.first.jobId);
    expect(readAfterWriteWarnings()).toEqual([]);
  });

  it('adds only the buffered creates that match the query, after the stored rows', async () => {
    const stored = storedJob({ id: 'stored-1', payload: { chatId: CHAT_ID } });
    install(realRepos({ queued: [stored] }));

    const seen = await runWithJobScope('job-absorbers', async () => {
      const repos = getChildRepositoriesProxy();
      const base = { priority: 0, attempts: 0, maxAttempts: 3, lastError: null, scheduledAt: 'now', startedAt: null, completedAt: null };
      const pending = await repos.backgroundJobs.create({ ...base, type: 'EMBEDDING_GENERATE', status: 'PENDING', payload: { chatId: CHAT_ID } });
      await repos.backgroundJobs.create({ ...base, type: 'EMBEDDING_GENERATE', status: 'HELD', payload: { chatId: CHAT_ID } });
      await repos.backgroundJobs.create({ ...base, type: 'EMBEDDING_GENERATE', status: 'PENDING', payload: { chatId: 'chat-2' } });
      await repos.backgroundJobs.create({ ...base, type: 'TITLE_UPDATE', status: 'PENDING', payload: { chatId: CHAT_ID } });
      const scoped = await repos.backgroundJobs.findAbsorbers('EMBEDDING_GENERATE', ['PENDING'], { payloadField: 'chatId', payloadValue: CHAT_ID });
      const unscoped = await repos.backgroundJobs.findAbsorbers('EMBEDDING_GENERATE', ['PENDING', 'HELD']);
      flushPendingWrites();
      return { pendingId: pending.id, scoped, unscoped };
    }, 'CONVERSATION_RENDER');

    expect(seen.scoped.map((job) => job.id)).toEqual(['stored-1', seen.pendingId]);
    expect(seen.unscoped).toHaveLength(4);
    expect(seen.unscoped[0].id).toBe('stored-1');
    expect(readAfterWriteWarnings()).toEqual([]);
  });

  it('still warns after a buffered job write the overlay does not answer', async () => {
    install(realRepos());

    await runWithJobScope('job-cancel-then-read', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.backgroundJobs.cancel('job-x');
      await repos.backgroundJobs.findAbsorbers('EMBEDDING_GENERATE', ['PENDING']);
      flushPendingWrites();
    }, 'CONVERSATION_RENDER');

    expect(readAfterWriteWarnings()).toEqual([
      expect.objectContaining({ readMethod: 'backgroundJobs.findAbsorbers', table: 'backgroundJobs' }),
    ]);
  });
});

describe('chats.findById after the title event (TITLE_UPDATE)', () => {
  const usage = { promptTokens: 120, completionTokens: 8, totalTokens: 128 };

  async function titleTail(jobType: 'TITLE_UPDATE' | 'MEMORY_EXTRACTION') {
    return runWithJobScope(`job-${jobType}`, async () => {
      const repos = getChildRepositoriesProxy();
      // The cheap-LLM call's accounting, then the job's system event, then the
      // chokepoint's re-read and rename.
      await repos.chats.addCallUsage(CHAT_ID, usage as never);
      if (jobType === 'TITLE_UPDATE') {
        await createTitleGenerationEvent(CHAT_ID, usage, 'openai', 'gpt-mini', 0.0001);
      } else {
        await createMemoryExtractionEvent(CHAT_ID, usage, 'openai', 'gpt-mini', 0.0001);
      }
      const outcome = await applyAutoTitle({
        userId: 'user',
        chatId: CHAT_ID,
        title: 'The Lighthouse Keeper',
        chatSettings: null,
        extraPatch: { lastRenameCheckInterchange: 3 },
        source: 'title-check',
      });
      return { outcome, methods: flushPendingWrites().map((write) => write.method) };
    }, jobType);
  }

  it('is exempt in TITLE_UPDATE: no warning, and the rename lands', async () => {
    const repos = realRepos();
    install(repos);

    const { outcome, methods } = await titleTail('TITLE_UPDATE');

    expect(outcome).toBe('applied');
    expect(methods).toEqual(['chats.addCallUsage', 'chats.addMessage', 'chats.update']);
    expect(repos.chats.findById).toHaveBeenCalledWith(CHAT_ID);
    expect(readAfterWriteWarnings()).toEqual([]);
  });

  it('still warns for the same read in another job type', async () => {
    install(realRepos());

    await titleTail('MEMORY_EXTRACTION');

    expect(readAfterWriteWarnings()).toEqual([
      expect.objectContaining({ jobType: 'MEMORY_EXTRACTION', readMethod: 'chats.findById', table: 'chats' }),
    ]);
  });

  it('still warns in TITLE_UPDATE after a chat write it is not exempt from', async () => {
    install(realRepos());

    await runWithJobScope('job-title-update-first', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.chats.update(CHAT_ID, { lastRenameCheckInterchange: 3 });
      await repos.chats.findById(CHAT_ID);
      flushPendingWrites();
    }, 'TITLE_UPDATE');

    expect(readAfterWriteWarnings()).toEqual([
      expect.objectContaining({ jobType: 'TITLE_UPDATE', readMethod: 'chats.findById' }),
    ]);
  });
});
