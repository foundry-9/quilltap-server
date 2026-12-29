/**
 * One job of a subject runs at a time, so the last one asked for is the last
 * one to finish (L063, L067, L075).
 *
 * The claimer passes over a job whose serial key belongs to a job that runs or
 * waits to be applied. A job that failed is not tried again once a newer job of
 * the same work takes its place. A row this build cannot read is given up with
 * the reason, and never keeps the jobs behind it from running.
 *
 * Real SQLite, the real dispatcher and the real queue; only the fork is a
 * stand-in that records what the child is sent.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));
// No turn here gets as far as a model.
jest.mock('@/lib/services/chat-message/orchestrator.service', () => ({ handleSendMessage: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleAutonomousRoomTurn } from '@/lib/background-jobs/handlers/autonomous-room-turn';
import {
  abandonInFlightJobs,
  dispatcherWake,
  handleChildJobResult,
  settlePostCommitWork,
  stopDispatcher,
} from '@/lib/background-jobs/host/job-dispatcher';
import { sendToChild } from '@/lib/background-jobs/host/processor-host';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { enqueue, enqueueAutonomousRoomTurn } from '@/lib/background-jobs/queue-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { JobPayloads } from '@/lib/schemas/job-payloads';
import type { BackgroundJob, BackgroundJobType } from '@/lib/schemas/types';
import { resumeAutonomousRoom, startAutonomousRoomManually, stopAutonomousRoom } from '@/lib/services/chat-message/autonomous-room.service';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

let instance: RealInstance;
let chatId: string;

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('qt-one-job-of-a-subject', { template: true });
}, 240_000);
afterAll(async () => { await instance?.stop(); });

const jobs = () => getRepositories().backgroundJobs;
const newChat = async (extra: Record<string, unknown> = {}): Promise<string> =>
  (await getRepositories().chats.create({ title: 'The lamp-lit quay', participants: [], tags: [], contextSummary: null, ...extra } as never)).id;
const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
async function settle(): Promise<void> {
  await settlePostCommitWork();
  await pause(120);
}
async function claim(): Promise<void> {
  dispatcherWake();
  await settle();
}

beforeEach(async () => {
  getRawDatabase()!.exec('DELETE FROM background_jobs');
  chatId = await newChat();
  jest.mocked(sendToChild).mockReset().mockReturnValue(true);
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null, stuckCheckTimer: null, wakeTimer: null, inFlight: new Map(),
    claiming: false, running: true, maxInFlight: 4,
    applyChain: Promise.resolve(), postCommitWork: new Set(), orphansReset: true,
  };
});
afterEach(async () => {
  stopDispatcher();
  await settle();
  globalThis.__quilltapJobDispatcher = undefined;
});

/** The jobs the child has and has not answered, in the order they were sent. */
const inChild = (): BackgroundJob[] => [...globalThis.__quilltapJobDispatcher!.inFlight.values()];
const sentIds = (): string[] => jest.mocked(sendToChild).mock.calls.flatMap(([msg]) => (msg.type === 'job' ? [msg.job.id] : []));
const only = <T>(list: T[]): T => {
  expect(list).toHaveLength(1);
  return list[0];
};
async function finish(job: BackgroundJob, writes: ChildWritePayload[] = []): Promise<void> {
  await handleChildJobResult({ type: 'job-result', jobId: job.id, ok: true, attempts: job.attempts, writes });
  await settle();
}
async function fail(job: BackgroundJob): Promise<void> {
  await handleChildJobResult({
    type: 'job-result', jobId: job.id, ok: false, attempts: job.attempts, writes: [], error: { message: 'The painter did not answer' },
  });
  await settle();
}
/** Whatever has run is answered newest first, the order that hurts, until nothing is left to run. */
async function finishNewestFirst(writesOf: (job: BackgroundJob) => ChildWritePayload[]): Promise<void> {
  for (let left = 20; inChild().length > 0 && left > 0; left--) {
    const job = inChild().at(-1)!;
    await finish(job, writesOf(job));
  }
}
/** Time passes: every retry is due. */
async function retriesComeDue(): Promise<void> {
  getRawDatabase()!.prepare('UPDATE background_jobs SET scheduledAt = ?').run(new Date(Date.now() - 1_000).toISOString());
  await claim();
}
const row = (id: string) => getRawDatabase()!
  .prepare('SELECT status, attempts, lastError, completedAt, payload FROM background_jobs WHERE id = ?')
  .get(id) as { status: string; attempts: number; lastError: string | null; completedAt: string | null; payload: string };

/** One subject whose older job must not have the last word: two requests, what each writes, and what then stands. */
interface Subject {
  type: BackgroundJobType;
  older: () => Record<string, unknown>;
  newer: () => Record<string, unknown>;
  writes: (job: BackgroundJob, mark: string) => ChildWritePayload[];
  stands: () => Promise<unknown>;
}

const CHARACTER = randomUUID();
const PAINTERS = { older: randomUUID(), newer: randomUUID() };
const chatNow = async () => (await getRepositories().chats.findById(chatId))!;

const PORTRAIT: Subject = {
  type: 'CHARACTER_AVATAR_GENERATION',
  older: () => ({ chatId, characterId: CHARACTER, imageProfileId: PAINTERS.older }),
  newer: () => ({ chatId, characterId: CHARACTER, imageProfileId: PAINTERS.newer }),
  writes: (_job, mark) => [{
    method: 'chats.setCharacterAvatar',
    args: [chatId, CHARACTER, { imageId: mark, generatedAt: new Date().toISOString(), afterMessageCount: 0 }],
  }],
  stands: async () => ((await chatNow()).characterAvatars as Record<string, { imageId: string }> | null)?.[CHARACTER]?.imageId,
};
const BACKDROP: Subject = {
  type: 'STORY_BACKGROUND_GENERATION',
  older: () => ({ chatId, imageProfileId: PAINTERS.older, characterIds: [CHARACTER] }),
  newer: () => ({ chatId, imageProfileId: PAINTERS.newer, characterIds: [CHARACTER] }),
  writes: (_job, mark) => [{ method: 'chats.update', args: [chatId, { storyBackgroundImageId: mark }] }],
  stands: async () => (await chatNow()).storyBackgroundImageId,
};
const SCENE: Subject = {
  type: 'SCENE_STATE_TRACKING',
  older: () => ({ chatId, characterIds: [CHARACTER], connectionProfileId: PAINTERS.older }),
  newer: () => ({ chatId, characterIds: [CHARACTER], connectionProfileId: PAINTERS.newer }),
  writes: (_job, mark) => [{
    method: 'chats.update',
    args: [chatId, { sceneState: { location: mark, characters: [], updatedAt: new Date().toISOString(), updatedAtMessageCount: 1 } }],
  }],
  stands: async () => {
    const scene = (await chatNow()).sceneState as unknown;
    return (typeof scene === 'string' ? JSON.parse(scene) : scene)?.location;
  },
};

async function ask(subject: Subject, which: 'older' | 'newer'): Promise<string> {
  const { jobId, isNew } = await enqueue(subject.type, subject[which]() as never);
  expect(isNew).toBe(true);
  // Two requests of one millisecond would have no older one.
  await pause(5);
  return jobId;
}

describe.each([
  ['L063 a portrait', PORTRAIT],
  ['L063 a backdrop', BACKDROP],
  ['L075 the scene', SCENE],
])('%s', (_name, subject) => {
  const marks = new Map<string, string>();
  const writesOf = (job: BackgroundJob) => subject.writes(job, marks.get(job.id)!);
  async function twoRequests() {
    const older = await ask(subject, 'older');
    marks.set(older, randomUUID());
    await claim();
    const newer = await ask(subject, 'newer');
    marks.set(newer, randomUUID());
    await claim();
    return { older, newer };
  }

  it('is the one of the newer request, whichever job would end first', async () => {
    const { newer } = await twoRequests();
    await finishNewestFirst(writesOf);
    expect(await subject.stands()).toBe(marks.get(newer));
  });

  it('waits for the older job, and is claimed when that one has been applied', async () => {
    const { older, newer } = await twoRequests();
    expect(sentIds()).toEqual([older]);
    expect(row(newer)).toMatchObject({ status: 'PENDING', attempts: 0 });
    await finish(only(inChild()), []);
    expect(sentIds()).toEqual([older, newer]);
  });

  it('stays the newer one when the older job failed and its retry comes due', async () => {
    const { older, newer } = await twoRequests();
    await fail(inChild().find(job => job.id === older)!);
    await finishNewestFirst(writesOf);
    await retriesComeDue();
    await finishNewestFirst(writesOf);
    expect(await subject.stands()).toBe(marks.get(newer));
    expect(row(older)).toMatchObject({ status: 'DEAD', attempts: 1, lastError: expect.stringContaining('newer request took its place') });
    expect(row(older).completedAt).not.toBeNull();
  });

  it('stays the newer one when the child died under the older job, or the server did', async () => {
    const { older, newer } = await twoRequests();
    // What a start does with the row a crash left behind, and with the ones that waited.
    globalThis.__quilltapJobDispatcher!.inFlight.clear();
    getRawDatabase()!.prepare("UPDATE background_jobs SET status = 'PENDING', attempts = 0 WHERE id = ?").run(newer);
    await jobs().resetAllProcessingJobs();
    await claim();
    await finishNewestFirst(writesOf);
    await retriesComeDue();
    await finishNewestFirst(writesOf);
    expect(await subject.stands()).toBe(marks.get(newer));
    expect(row(older).status).toBe('DEAD');
  });
});

it('L063 a finished job keeps its subject while its result waits to be applied', async () => {
  const older = await ask(PORTRAIT, 'older');
  await claim();
  const newer = await ask(PORTRAIT, 'newer');
  let letGo: () => void = () => {};
  // Another job's writes are being applied.
  globalThis.__quilltapJobDispatcher!.applyChain = new Promise<void>(resolve => { letGo = resolve; });

  const drawing = only(inChild());
  const ended = finish(drawing, PORTRAIT.writes(drawing, randomUUID()));
  await claim();
  expect(inChild()).toEqual([]);
  expect(sentIds()).toEqual([older]);

  letGo();
  await ended;
  expect(sentIds()).toEqual([older, newer]);
});

describe('the other subjects of the rule', () => {
  const later: Array<[string, BackgroundJobType, () => Record<string, unknown>]> = [
    ['one item\'s picture', 'WARDROBE_ITEM_IMAGE_GENERATION', () => ({ chatId, characterId: CHARACTER, itemId: CHARACTER })],
    ['one character\'s change of clothes', 'WARDROBE_OUTFIT_ANNOUNCEMENT', () => ({ chatId, characterId: CHARACTER })],
    ['a character\'s maintenance', 'MEMORY_MAINTENANCE', () => ({ characterId: CHARACTER, reason: 'manual' })],
  ];
  it.each(later)('%s: two jobs do not run side by side', async (_name, type, payload) => {
    const first = await enqueue(type, payload() as never);
    await claim();
    const second = await enqueue(type, payload() as never);
    await claim();
    expect(sentIds()).toEqual([first.jobId]);
    await finish(only(inChild()));
    expect(sentIds()).toEqual([first.jobId, second.jobId]);
  });
});

describe('a newer job that takes the place of a failed one', () => {
  const failedBeside = async (type: BackgroundJobType, older: Record<string, unknown>, newer: Record<string, unknown>) => {
    const first = await enqueue(type, older as never);
    await claim();
    await pause(5);
    const second = await enqueue(type, newer as never);
    await claim();
    await fail(inChild().find(job => job.id === first.jobId)!);
    return { older: first.jobId, newer: second.jobId };
  };

  it('does what the failed one was asked for and it was not', async () => {
    const reroll = { ...PORTRAIT.older(), force: true };
    const portrait = await failedBeside(PORTRAIT.type, reroll, PORTRAIT.newer());
    expect(only(inChild())).toMatchObject({ id: portrait.newer, payload: reroll });
    expect(row(portrait.older).status).toBe('DEAD');
    await finish(only(inChild()));

    const render = await failedBeside('CONVERSATION_RENDER', { chatId, fullReembed: true }, { chatId });
    expect(only(inChild())).toMatchObject({ id: render.newer, payload: { chatId, fullReembed: true } });
  });

  it('leaves alone a failed job of other work, and one that is newer', async () => {
    const uncensored = { ...BACKDROP.older(), forceUncensored: true };
    const kinds = await failedBeside(BACKDROP.type, uncensored, BACKDROP.newer());
    expect(row(kinds.older).status).toBe('FAILED');
    await finish(only(inChild()));

    const { older, newer } = await failedBeside(SCENE.type, SCENE.older(), SCENE.newer());
    expect(row(older).status).toBe('DEAD');
    await fail(only(inChild()));
    expect(row(newer)).toMatchObject({ status: 'FAILED', attempts: 1 });
  });

  it('is not needed for a retry: a failed job with nothing newer is tried again', async () => {
    const { jobId } = await enqueue(SCENE.type, SCENE.older() as never);
    await claim();
    await fail(only(inChild()));
    await retriesComeDue();
    expect(only(inChild())).toMatchObject({ id: jobId, attempts: 2 });
  });

  it('takes the place even when the failed one is due first', async () => {
    const { jobId: older } = await enqueue(SCENE.type, SCENE.older() as never);
    await claim();
    await fail(only(inChild()));
    await pause(5);
    const newer = await jobs().create({
      ...(await jobs().findById(older))!, status: 'PENDING', attempts: 0, payload: SCENE.newer(),
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    getRawDatabase()!.prepare('UPDATE background_jobs SET scheduledAt = ? WHERE id = ?').run(new Date(Date.now() - 1_000).toISOString(), older);
    await claim();
    expect(inChild()).toEqual([]);
    expect(row(older).status).toBe('DEAD');
    expect(row(newer.id).status).toBe('PENDING');
  });
});

describe('L067 a room stopped and started again while a character speaks', () => {
  const turns = () => getRawDatabase()!
    .prepare(`SELECT id, status, json_extract(payload, '$.runId') AS runId FROM background_jobs
              WHERE type = 'AUTONOMOUS_ROOM_TURN' AND status IN ('PENDING', 'PROCESSING') ORDER BY createdAt`)
    .all() as Array<{ id: string; status: string; runId: string }>;
  /** Run code as the child does, and answer what it would send. */
  async function asChild(job: BackgroundJob, work: () => Promise<unknown>): Promise<ChildWritePayload[]> {
    process.env.QUILLTAP_JOB_CHILD = '1';
    _resetRepositoriesForTesting();
    try {
      return structuredClone(await runWithJobScope(job.id, async () => {
        await work();
        return flushPendingWrites();
      }));
    } finally {
      delete process.env.QUILLTAP_JOB_CHILD;
      _resetRepositoriesForTesting();
    }
  }

  beforeEach(async () => { chatId = await newChat({ chatType: 'autonomous' }); });

  it('has a turn of the new run on the way when the old turn ends', async () => {
    const first = await startAutonomousRoomManually(chatId, SINGLE_USER_ID);
    await claim();
    const speaking = only(inChild());
    await stopAutonomousRoom(chatId);
    const second = await startAutonomousRoomManually(chatId, SINGLE_USER_ID);
    expect([first.ok, second.ok]).toEqual([true, true]);
    await claim();

    // Any turn the child was given beside the old one runs through its guards now.
    for (const beside of inChild().filter(job => job.id !== speaking.id)) {
      await finish(beside, await asChild(beside, () => handleAutonomousRoomTurn(beside)));
    }
    // The old turn finds its run superseded, and queues nothing.
    await finish(speaking, await asChild(speaking, () => handleAutonomousRoomTurn(speaking)));

    const { currentRunId, runState } = await chatNow();
    expect(runState).toBe('running');
    expect(turns()).toEqual([{ id: expect.any(String), status: 'PROCESSING', runId: currentRunId }]);
  });

  it('has one turn on the way, not two, after Pause and Resume in mid-turn', async () => {
    await startAutonomousRoomManually(chatId, SINGLE_USER_ID);
    await claim();
    const speaking = only(inChild());
    const { currentRunId: runId } = await chatNow();
    await getRepositories().chats.update(chatId, { runState: 'paused', runPausedAt: new Date().toISOString() } as never);
    await resumeAutonomousRoom(chatId, SINGLE_USER_ID);
    await claim();
    expect(turns().map(turn => turn.status)).toEqual(['PROCESSING', 'PENDING']);

    // The turn ends as a turn does: it queues the next one.
    await finish(speaking, await asChild(speaking, () => enqueueAutonomousRoomTurn({ chatId, runId: runId! })));

    expect(turns()).toEqual([{ id: expect.any(String), status: 'PROCESSING', runId }]);
  });
});

describe('what stands before a job in the queue', () => {
  const title = (chat: string): JobPayloads['TITLE_UPDATE'] => ({ chatId: chat, connectionProfileId: PAINTERS.older, currentInterchange: 3 });
  const insert = (type: string, payload: string): string => {
    const id = randomUUID();
    const at = new Date(Date.now() - 60_000).toISOString();
    getRawDatabase()!.prepare(`INSERT INTO background_jobs
      (id, userId, type, status, payload, priority, attempts, maxAttempts, scheduledAt, createdAt, updatedAt)
      VALUES (?, ?, ?, 'PENDING', ?, 400, 0, 3, ?, ?, ?)`).run(id, SINGLE_USER_ID, type, payload, at, at, at);
    return id;
  };

  it.each([
    ['of a type this build does not know', 'A_RETIRED_TYPE', '{}', 'A_RETIRED_TYPE'],
    ['whose payload lacks what its type needs', 'TITLE_UPDATE', JSON.stringify({ chatId: 'the quay at noon' }), 'connectionProfileId'],
    ['whose payload is no JSON', 'TITLE_UPDATE', '{"chatId":', 'payload'],
  ])('a row %s is given up with the reason, and the next job runs', async (_name, type, payload, reason) => {
    const unreadable = insert(type, payload);
    const { jobId } = await enqueue('TITLE_UPDATE', title(chatId));
    await claim();

    expect(only(inChild()).id).toBe(jobId);
    expect(row(unreadable)).toMatchObject({ status: 'DEAD', attempts: 0, lastError: expect.stringContaining(reason) });
    expect(row(unreadable).lastError).not.toContain('the quay at noon');
    expect(row(unreadable).completedAt).not.toBeNull();
  });

  it('any number of jobs that must wait does not hide one that need not', async () => {
    const running = await enqueue('CONTEXT_SUMMARY', { chatId, connectionProfileId: PAINTERS.older });
    await claim();
    for (let i = 0; i < 60; i++) insert('CONTEXT_SUMMARY', JSON.stringify({ chatId, connectionProfileId: PAINTERS.older }));
    const elsewhere = await enqueue('CONTEXT_SUMMARY', { chatId: await newChat(), connectionProfileId: PAINTERS.older });
    await claim();
    expect(inChild().map(job => job.id)).toEqual([running.jobId, elsewhere.jobId]);
  });

  it('a job handed back lets the next one of its subject run', async () => {
    const running = await enqueue(PORTRAIT.type, { ...PORTRAIT.older(), awaitingTurn: true } as never);
    await claim();
    const next = await enqueue(PORTRAIT.type, PORTRAIT.newer() as never);
    await claim();
    expect(inChild().map(job => job.id)).toEqual([running.jobId]);
    await abandonInFlightJobs('Background-job child exited');
    await claim();
    expect(inChild().map(job => job.id)).toEqual([next.jobId]);
  });
});
