/**
 * A request merged into a job that is already waiting is run with what the
 * latest request named. The jobs here read their connection profile (and a
 * title its checkpoint, a sweep whether to wait) from the payload, so a waiting
 * job that kept its own ran on the profile chosen before, or failed when that
 * one had been deleted since (L361).
 *
 * A job that is running already has read its payload: it is left alone and
 * still stands for the request. So is a waiting job when the request comes from
 * a job, made from a payload older than the one that waits.
 *
 * Real SQLite; the jobs are queued and never claimed by a processor.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction';
import { priorityForLane } from '@/lib/background-jobs/job-lanes';
import {
  enqueueCarinaMemoryExtraction,
  enqueueHistorySweep,
  enqueueMemoryExtraction,
  enqueueMemoryRegenerateChat,
  enqueueTitleUpdate,
  type EnqueueJobOptions,
} from '@/lib/background-jobs/queue-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJob, BackgroundJobStatus, BackgroundJobType } from '@/lib/schemas/types';
import { triggerTurnMemoryExtraction } from '@/lib/services/chat-message/memory-trigger.service';

let instance: RealInstance;
const jobs = () => getRepositories().backgroundJobs;

beforeAll(async () => {
  instance = await startRealInstance('qt-latest-request');
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(() => { getRawDatabase()!.exec('DELETE FROM background_jobs'); });
afterEach(() => { jest.restoreAllMocks(); });

type Payload = Record<string, unknown>;

function jobIn(status: BackgroundJobStatus, type: BackgroundJobType, payload: Payload, startedAt?: string): Promise<BackgroundJob> {
  const past = new Date(Date.now() - 1_000).toISOString();
  const running = status === 'PROCESSING';
  return jobs().create({
    type, status, payload, priority: priorityForLane('conversation'), attempts: running ? 1 : 0, maxAttempts: 3,
    lastError: null, scheduledAt: past, startedAt: running ? startedAt ?? past : null, completedAt: null,
  });
}

const all = (type: BackgroundJobType) => jobs().findAbsorbers(type, ['PENDING', 'PROCESSING']);
const payloadOf = async (id: string) => (await jobs().findById(id))?.payload;

const PROFILE_A = randomUUID();
const PROFILE_B = randomUUID();
const chatId = randomUUID();
const opener = randomUUID();
const carinaMessageId = randomUUID();
const answererId = randomUUID();

/** Each type that absorbs into a running job too, with one request of it for a given profile. */
const TYPES: Array<[
  BackgroundJobType,
  (connectionProfileId: string) => Payload,
  (payload: never, options?: EnqueueJobOptions) => Promise<unknown>,
]> = [
  ['MEMORY_REGENERATE_CHAT', connectionProfileId => ({ chatId, connectionProfileId }), enqueueMemoryRegenerateChat],
  ['TITLE_UPDATE', connectionProfileId => ({ chatId, connectionProfileId, currentInterchange: 3 }), enqueueTitleUpdate],
  ['CARINA_MEMORY_EXTRACTION', connectionProfileId => ({ chatId, carinaMessageId, answererId, connectionProfileId }), enqueueCarinaMemoryExtraction],
  [
    'MEMORY_EXTRACTION',
    connectionProfileId => ({ chatId, turnOpenerMessageId: null, extractionAnchorMessageId: 'anchor', connectionProfileId }),
    enqueueMemoryExtraction,
  ],
];

describe('a request for another connection profile (L361)', () => {
  it.each(TYPES)('%s: the waiting job takes the newer profile', async (type, request, enqueue) => {
    const waiting = await jobIn('PENDING', type, request(PROFILE_A));

    await enqueue(request(PROFILE_B) as never);

    expect(await all(type)).toHaveLength(1);
    expect(await payloadOf(waiting.id)).toEqual(request(PROFILE_B));
  });

  it.each(TYPES)('%s: a running job stands for the request and is left alone', async (type, request, enqueue) => {
    const running = await jobIn('PROCESSING', type, request(PROFILE_A));

    await enqueue(request(PROFILE_B) as never);

    expect(await all(type)).toHaveLength(1);
    expect(await payloadOf(running.id)).toEqual(request(PROFILE_A));
  });

  it.each(TYPES)('%s: so does one claimed between the read and the write', async (type, request, enqueue) => {
    const waiting = await jobIn('PENDING', type, request(PROFILE_A));
    const repo = jobs();
    const read = repo.findAbsorbers.bind(repo);
    jest.spyOn(repo, 'findAbsorbers').mockImplementationOnce(async (...args) => {
      const found = await read(...args);
      await repo.claimNextJob();
      return found;
    });

    await enqueue(request(PROFILE_B) as never);

    expect(await all(type)).toHaveLength(1);
    expect(await jobs().findById(waiting.id)).toMatchObject({ status: 'PROCESSING', payload: request(PROFILE_A) });
  });

  it.each(TYPES)('%s: one cancelled between the read and the write does not', async (type, request, enqueue) => {
    const waiting = await jobIn('PENDING', type, request(PROFILE_A));
    const repo = jobs();
    const read = repo.findAbsorbers.bind(repo);
    jest.spyOn(repo, 'findAbsorbers').mockImplementationOnce(async (...args) => {
      const found = await read(...args);
      await repo.delete(waiting.id);
      return found;
    });

    await enqueue(request(PROFILE_B) as never);

    expect((await all(type)).map(job => job.payload)).toEqual([expect.objectContaining({ connectionProfileId: PROFILE_B })]);
  });

  it.each(TYPES)('%s: a request a job makes from its own older payload is absorbed and changes nothing', async (type, request, enqueue) => {
    const waiting = await jobIn('PENDING', type, request(PROFILE_B));

    await enqueue(request(PROFILE_A) as never, { keepWaitingPayload: true });

    expect(await all(type)).toHaveLength(1);
    expect(await payloadOf(waiting.id)).toEqual(request(PROFILE_B));
  });

  it.each(TYPES)('%s: beside a running job, the one that waits takes it', async (type, request, enqueue) => {
    const running = await jobIn('PROCESSING', type, request(PROFILE_A));
    const waiting = await jobIn('PENDING', type, request(PROFILE_A));

    await enqueue(request(PROFILE_B) as never);

    expect(await all(type)).toHaveLength(2);
    expect(await payloadOf(running.id)).toEqual(request(PROFILE_A));
    expect(await payloadOf(waiting.id)).toEqual(request(PROFILE_B));
  });
});

describe('a title check merged into a waiting one (L361)', () => {
  it.each([[3, 5], [5, 3]])('waiting at interchange %i, asked at %i: keeps the higher', async (waitingAt, askedAt) => {
    const waiting = await jobIn('PENDING', 'TITLE_UPDATE', { chatId, connectionProfileId: PROFILE_A, currentInterchange: waitingAt });

    await enqueueTitleUpdate({ chatId, connectionProfileId: PROFILE_B, currentInterchange: askedAt });

    expect(await all('TITLE_UPDATE')).toHaveLength(1);
    expect(await payloadOf(waiting.id)).toEqual({ chatId, connectionProfileId: PROFILE_B, currentInterchange: 5 });
  });

  it('takes a later interchange for the same profile', async () => {
    const waiting = await jobIn('PENDING', 'TITLE_UPDATE', { chatId, connectionProfileId: PROFILE_A, currentInterchange: 3 });

    await enqueueTitleUpdate({ chatId, connectionProfileId: PROFILE_A, currentInterchange: 5 });

    expect(await payloadOf(waiting.id)).toMatchObject({ currentInterchange: 5 });
  });
});

describe('a turn that already has a waiting job (L361)', () => {
  const joinedTurn = { turnOpenerMessageId: null, lineIds: [randomUUID()] };
  const reread = { messageIds: [randomUUID()], reason: 'message-edit' as const };

  /** A chat with one played turn, so the live path finds its opener. */
  async function playedChat(): Promise<{ id: string; openerId: string }> {
    const chat = await getRepositories().chats.create({
      title: 'The lighthouse', participants: [], messageCount: 0, tags: [],
    } as never);
    const openerId = randomUUID();
    const createdAt = new Date().toISOString();
    await getRepositories().chats.addMessage(chat.id, {
      type: 'message', id: openerId, role: 'USER', content: 'Is the lamp lit?', attachments: [], createdAt,
    } as never);
    return { id: chat.id, openerId };
  }

  it.each([
    ['live job', {}],
    ['rebuild', { backfill: true }],
    ['reread', { backfill: true, reread }],
    ['job whose opener was deleted', { joinedTurn }],
  ])('a live turn gives a waiting %s its profile and nothing else', async (_label, extra) => {
    const chat = await playedChat();
    const before = { chatId: chat.id, turnOpenerMessageId: chat.openerId, extractionAnchorMessageId: null, connectionProfileId: PROFILE_A, ...extra };
    const waiting = await jobIn('PENDING', 'MEMORY_EXTRACTION', before);

    await triggerTurnMemoryExtraction(getRepositories(), {
      chatId: chat.id, userId: 'me', connectionProfile: { id: PROFILE_B } as never, chatSettings: { cheapLLMSettings: {} } as never,
    });

    expect(await all('MEMORY_EXTRACTION')).toHaveLength(1);
    expect(await payloadOf(waiting.id)).toEqual({ ...before, connectionProfileId: PROFILE_B });
  });

  it('a job that puts its turn off leaves the newer waiting request as it is', async () => {
    const turn = { chatId, turnOpenerMessageId: opener, extractionAnchorMessageId: null };
    const start = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1_000).toISOString();
    await jobIn('PROCESSING', 'MEMORY_EXTRACTION', { ...turn, connectionProfileId: PROFILE_A }, start(60));
    const running = await jobIn('PROCESSING', 'MEMORY_EXTRACTION', { ...turn, connectionProfileId: PROFILE_A }, start(30));
    const waiting = await jobIn('PENDING', 'MEMORY_EXTRACTION', { ...turn, connectionProfileId: PROFILE_B });

    await handleMemoryExtraction(running);

    expect(await all('MEMORY_EXTRACTION')).toHaveLength(3);
    expect(await payloadOf(waiting.id)).toEqual(waiting.payload);
  });
});

describe('Sweep now beside a scheduled sweep (L361)', () => {
  const historyId = randomUUID();

  it('makes the waiting sweep one that does not wait, and a scheduled one never undoes it', async () => {
    const waiting = await jobIn('PENDING', 'HISTORY_SWEEP', { historyId });

    expect(await enqueueHistorySweep({ historyId, ignoreWait: true })).toEqual({ jobId: waiting.id, isNew: false });
    expect(await payloadOf(waiting.id)).toEqual({ historyId, ignoreWait: true });

    await enqueueHistorySweep({ historyId });
    expect(await payloadOf(waiting.id)).toEqual({ historyId, ignoreWait: true });
    expect(await all('HISTORY_SWEEP')).toHaveLength(1);
  });
});
