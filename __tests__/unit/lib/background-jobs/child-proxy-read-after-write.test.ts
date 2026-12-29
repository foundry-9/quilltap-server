/**
 * The job child's read-after-write warning keeps its meaning (#647).
 *
 * Three reads tripped "Read after buffered write on same table" on every chat
 * turn. Each is pinned here, run through the real code that makes it:
 *
 *   - `conversationChunks` reads (`CONVERSATION_RENDER`): the handler reads
 *     the chat's chunks once, before it upserts any, so no read follows a
 *     chunk write. The read itself is not exempt: after an upsert it warns.
 *   - `backgroundJobs.findAbsorbers` (every deduped enqueue): answered through
 *     the queued-job overlay, so an enqueue sees a job this job already
 *     enqueued, and the buffered creates no longer warn.
 *   - `chats.findById` in `TITLE_UPDATE` (`applyAutoTitle`'s re-read): the
 *     handler records the title event after the re-read, so no read follows
 *     its `chats.addMessage` (pinned through the handler in
 *     `handlers/title-update.test.ts`). The read itself is not exempt: after
 *     the title event, or any other chat write, it warns.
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
import { createTitleGenerationEvent } from '@/lib/services/system-events.service';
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
      findWhisperTargets: jest.fn(async () => []),
    },
    conversationChunks: {
      findByChatId: jest.fn(async () => []),
      findByInterchangeIndex: jest.fn(async () => null),
      upsert: jest.fn(),
      deleteByIdsForChat: jest.fn(),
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

describe('conversationChunks reads (CONVERSATION_RENDER)', () => {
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

    expect(repos.conversationChunks.findByChatId).toHaveBeenCalledTimes(1);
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

  it('is not exempt: a re-read after the title event still warns', async () => {
    install(realRepos());

    const outcome = await runWithJobScope('job-title-update', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.chats.addCallUsage(CHAT_ID, usage as never);
      await createTitleGenerationEvent(CHAT_ID, usage, 'openai', 'gpt-mini', 0.0001);
      const result = await applyAutoTitle({
        userId: 'user',
        chatId: CHAT_ID,
        title: 'The Lighthouse Keeper',
        chatSettings: null,
        extraPatch: { lastRenameCheckInterchange: 3 },
        source: 'title-check',
      });
      flushPendingWrites();
      return result;
    }, 'TITLE_UPDATE', () => undefined);

    expect(outcome).toBe('applied');
    expect(readAfterWriteWarnings()).toEqual([
      expect.objectContaining({ jobType: 'TITLE_UPDATE', readMethod: 'chats.findById', table: 'chats' }),
    ]);
  });

  it('does not warn when the re-read comes before the title event', async () => {
    install(realRepos());

    const methods = await runWithJobScope('job-title-update-ordered', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.chats.addCallUsage(CHAT_ID, usage as never);
      await applyAutoTitle({
        userId: 'user',
        chatId: CHAT_ID,
        title: 'The Lighthouse Keeper',
        chatSettings: null,
        extraPatch: { lastRenameCheckInterchange: 3 },
        source: 'title-check',
      });
      await createTitleGenerationEvent(CHAT_ID, usage, 'openai', 'gpt-mini', 0.0001);
      return flushPendingWrites().map((write) => write.method);
    }, 'TITLE_UPDATE', () => undefined);

    // The usage is not among them: it travels at once.
    expect(methods).toEqual(['chats.update', 'chats.addMessage']);
    expect(readAfterWriteWarnings()).toEqual([]);
  });
});
