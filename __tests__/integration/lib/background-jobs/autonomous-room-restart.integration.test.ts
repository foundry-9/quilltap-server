/**
 * What a restart makes of the rooms that were running, and what Resume makes of
 * settings that cannot be read.
 *
 * A room's paused time is left out of its time limit once, when Quilltap
 * restarts during the first turn after a Resume.
 *
 * At a start, two things look at that turn: the reconcile of the rooms, and the
 * dispatcher's first start, which gives up the broken-off job. Either can come
 * first, because anything a start-up phase queues starts the dispatcher.
 *
 * Real SQLite, the real queue, dispatcher, room service and turn handler. The
 * fork is a stand-in, the provider says nothing, and the clock is set by hand.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));
jest.mock('@/lib/services/chat-message/orchestrator.service', () => ({ handleSendMessage: jest.fn() }));
jest.mock('@/lib/chat/turn-manager', () => ({
  ...jest.requireActual('@/lib/chat/turn-manager'),
  selectNextSpeaker: () => ({ nextSpeakerId: 'p1', reason: 'next', cycleComplete: false }),
}));

jest.unmock('@/lib/auth/session');
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}));

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getAutonomousRunId } from '@/lib/background-jobs/autonomous-run-context';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleAutonomousRoomTurn } from '@/lib/background-jobs/handlers/autonomous-room-turn';
import {
  dispatcherWake, handleChildJobResult, settlePostCommitWork, startDispatcher, stopDispatcher,
} from '@/lib/background-jobs/host/job-dispatcher';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { logger } from '@/lib/logger';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';
import {
  pauseAutonomousRoom, reconcileAutonomousRunsAtStartup, resumeAutonomousRoom, startAutonomousRoomManually,
} from '@/lib/services/chat-message/autonomous-room.service';
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service';
import { POST } from '@/server/routes/v1/chats/[id]/autonomous-room/route';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TURN = 10 * MINUTE;

let instance: RealInstance;
let chatId: string;
let played: number;
let childIsThere: boolean;

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('qt-room-restart', { template: true });
}, 240_000);
afterAll(async () => { await instance?.stop(); });

const later = (ms: number) => { jest.setSystemTime(Date.now() + ms); };
const room = async () => (await getRepositories().chats.findById(chatId))!;
const inChild = (): BackgroundJob | undefined => [...(globalThis.__quilltapJobDispatcher?.inFlight.values() ?? [])][0];
async function until(what: string, yes: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !yes(); i++) await new Promise(resolve => { setTimeout(resolve, 5); });
  if (!yes()) throw new Error(`Never came: ${what}`);
}

/** The dispatcher's first start in a process, which hands back what the last one left. */
async function dispatcherStarts(): Promise<void> {
  childIsThere = false;
  startDispatcher(() => childIsThere);
  await until('the orphans are handed back', () => getRawDatabase()!
    .prepare("SELECT 1 FROM background_jobs WHERE status = 'PROCESSING'").all().length === 0);
  await settlePostCommitWork();
  childIsThere = true;
}
async function claimed(): Promise<BackgroundJob> {
  dispatcherWake();
  await until('a turn is claimed', () => inChild() !== undefined);
  return inChild()!;
}

/** One turn, from its claim to the commit of what it wrote, or its failure. */
async function turn(ok = true): Promise<void> {
  const job = await claimed();
  let writes: ChildWritePayload[] = [];
  if (ok) {
    process.env.QUILLTAP_JOB_CHILD = '1';
    _resetRepositoriesForTesting();
    try {
      writes = structuredClone(await runWithJobScope(job.id, async () => {
        await handleAutonomousRoomTurn(job);
        return flushPendingWrites();
      }));
    } finally {
      delete process.env.QUILLTAP_JOB_CHILD;
      _resetRepositoriesForTesting();
    }
  } else {
    later(TURN);
  }
  await handleChildJobResult({
    type: 'job-result', jobId: job.id, ok, attempts: job.attempts, writes, ...(ok ? {} : { error: { message: 'constraint failed' } }),
  } as Parameters<typeof handleChildJobResult>[0]);
  await settlePostCommitWork();
}
/** Turns until the run rests, or far more of them than the hour holds. */
async function playOn(): Promise<void> {
  for (let i = 0; i < 12 && (await room()).runState === 'running'; i++) await turn();
}

type Order = 'the reconcile first' | 'the dispatcher first';
/** Quilltap goes down at once after the next turn is claimed, and is away for an hour. */
async function restart(order: Order): Promise<void> {
  await claimed();
  stopDispatcher();
  globalThis.__quilltapJobDispatcher = undefined;
  later(HOUR);
  if (order === 'the reconcile first') await reconcileAutonomousRunsAtStartup();
  await dispatcherStarts();
  if (order === 'the dispatcher first') await reconcileAutonomousRunsAtStartup();
  expect((await room()).runState).toBe('paused');
}
const resume = async () => expect(await resumeAutonomousRoom(chatId, SINGLE_USER_ID)).toMatchObject({ ok: true });

beforeEach(async () => {
  jest.useFakeTimers({
    now: new Date('2026-05-01T12:00:00.000Z'),
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime'],
  });
  getRawDatabase()!.exec('DELETE FROM background_jobs');
  globalThis.__quilltapJobDispatcher = undefined;
  played = 0;
  chatId = (await getRepositories().chats.create({
    title: 'The lamp-lit quay', participants: [], tags: [], contextSummary: null, chatType: 'autonomous', budgetMaxWallClockMs: HOUR,
  } as never)).id;
  jest.mocked(handleSendMessage).mockImplementation(async () => {
    expect(getAutonomousRunId()).not.toBeNull();
    played++;
    later(TURN);
    await getRepositories().chats.update(chatId, { lastMessageAt: new Date().toISOString() });
    return new ReadableStream({ start: (controller) => controller.close() }) as never;
  });
  await dispatcherStarts();
});
afterEach(async () => {
  stopDispatcher();
  await settlePostCommitWork();
  globalThis.__quilltapJobDispatcher = undefined;
  jest.useRealTimers();
});

/** The turn that was queued before the pause finds the room paused, and ends. */
const leftOverTurn = async () => {
  const before = played;
  await turn();
  expect(played).toBe(before);
};
const CAUSES = {
  'a Pause by hand': async () => { await pauseAutonomousRoom(chatId); await leftOverTurn(); },
  'a turn that could not be saved': async () => { await turn(false); },
  'the daily budget': async () => {
    // As the turn handler writes it.
    const at = new Date().toISOString();
    await getRepositories().chats.update(chatId, {
      runState: 'paused', runStateMessage: 'budget:tokens_user_daily', runEndedAt: at, runPausedAt: at,
    } as never);
    await leftOverTurn();
  },
};

describe.each(Object.keys(CAUSES) as Array<keyof typeof CAUSES>)('a room paused by %s for 15 hours', (cause) => {
  it.each([
    ['the reconcile first', 1], ['the dispatcher first', 1],
    ['the reconcile first', 2], ['the dispatcher first', 2],
  ] as Array<[Order, number]>)('keeps its hour, with %s and restarts: %d', async (order, restarts) => {
    expect(await startAutonomousRoomManually(chatId, SINGLE_USER_ID)).toMatchObject({ ok: true });
    await turn();
    await turn();
    await CAUSES[cause]();
    expect((await room()).runState).toBe('paused');
    later(15 * HOUR);
    await resume();
    for (let i = 0; i < restarts; i++) {
      await restart(order);
      await resume();
    }

    expect((await room()).runPausedAccumMs! / HOUR).toBeCloseTo(15 + restarts, 2);
    await playOn();
    // Six ten-minute turns are an hour, and no near-end warning fell between 50 and 60 minutes, so one last
    // turn is owed. The one that could not be saved was one of the six.
    expect([(await room()).runState, played]).toEqual(['budgetExhausted', cause === 'a turn that could not be saved' ? 6 : 7]);
  });
});

it.each(['the reconcile first', 'the dispatcher first'] as Order[])(
  'a second run broken off in its first turn keeps its hour, with %s', async (order) => {
    await startAutonomousRoomManually(chatId, SINGLE_USER_ID);
    await playOn();
    expect([(await room()).runState, played]).toEqual(['budgetExhausted', 7]);
    later(24 * HOUR);
    await startAutonomousRoomManually(chatId, SINGLE_USER_ID);
    await restart(order);
    await resume();
    expect((await room()).runPausedAccumMs! / HOUR).toBeCloseTo(1, 2);
    await playOn();
    expect([(await room()).runState, played]).toEqual(['budgetExhausted', 14]);
  });

describe('a start-up that cannot read everything', () => {
  const LAST_MESSAGE = '2026-05-01T12:10:00.000Z';
  const CLAIMED = '2026-05-01T12:20:00.000Z';
  let second: string;
  const jobs = () => getRepositories().backgroundJobs;
  const pauseOf = async (id: string) => {
    const { runState, runStateMessage, runPausedAt } = (await getRepositories().chats.findById(id))!;
    return [runState, runStateMessage, runPausedAt];
  };
  const givenUp = (id: string, runId: string) => jobs().create({
    type: 'AUTONOMOUS_ROOM_TURN', status: 'DEAD', payload: { chatId: id, runId }, priority: 0, attempts: 1, maxAttempts: 1,
    lastError: null, scheduledAt: CLAIMED, startedAt: CLAIMED, completedAt: null,
  } as never, { createdAt: CLAIMED });

  /** Two rooms that were running, each with a turn that was given up. */
  beforeEach(async () => {
    stopDispatcher();
    const running = { runState: 'running', runStartedAt: '2026-05-01T12:00:00.000Z', lastMessageAt: LAST_MESSAGE };
    second = (await getRepositories().chats.create({
      title: 'The glass arcade', participants: [], tags: [], contextSummary: null, chatType: 'autonomous',
    } as never)).id;
    await getRepositories().chats.update(chatId, { ...running, currentRunId: '11111111-1111-4111-8111-111111111111' } as never);
    await getRepositories().chats.update(second, { ...running, currentRunId: '22222222-2222-4222-8222-222222222222' } as never);
    later(HOUR);
    jest.mocked(logger.warn).mockClear();
  });

  it.each(['{"chatId": "', '[]', 'null'])('passes over a turn job whose payload is %s, and pauses both rooms', async (payload) => {
    const bad = await givenUp(chatId, '11111111-1111-4111-8111-111111111111');
    await givenUp(second, '22222222-2222-4222-8222-222222222222');
    getRawDatabase()!.prepare('UPDATE background_jobs SET payload = ? WHERE id = ?').run(payload, bad.id);

    await expect(reconcileAutonomousRunsAtStartup()).resolves.toEqual({ reconciledCount: 2 });

    expect(await pauseOf(chatId)).toEqual(['paused', 'restart:interrupted', LAST_MESSAGE]);
    expect(await pauseOf(second)).toEqual(['paused', 'restart:interrupted', CLAIMED]);
    expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).toContain(bad.id);
  });

  it('pauses the rooms by their own stamps when the jobs cannot be read', async () => {
    const mend = instance.breakTable('background_jobs');
    try {
      await expect(reconcileAutonomousRunsAtStartup()).resolves.toEqual({ reconciledCount: 2 });
    } finally {
      mend();
    }
    for (const id of [chatId, second]) expect(await pauseOf(id)).toEqual(['paused', 'restart:interrupted', LAST_MESSAGE]);
    expect(jest.mocked(logger.warn).mock.calls.map(([message]) => message))
      .toContain('Autonomous-room: the turn jobs could not be read at startup; going by the rooms’ own stamps');
  });

  it('goes on to the next room when one cannot be paused', async () => {
    const { chats } = getRepositories();
    const update = chats.update.bind(chats);
    const spy = jest.spyOn(chats, 'update').mockImplementation(async (id, patch) => {
      if (id === chatId) throw new Error('database is locked');
      return update(id, patch);
    });
    try {
      await expect(reconcileAutonomousRunsAtStartup()).resolves.toEqual({ reconciledCount: 1 });
    } finally {
      spy.mockRestore();
    }
    expect((await pauseOf(second))[0]).toBe('paused');
    // Left for the next start-up, and for the tests that follow.
    await reconcileAutonomousRunsAtStartup();
    expect((await pauseOf(chatId))[0]).toBe('paused');
  });
});

describe('the autonomous-room settings cannot be read', () => {
  const act = (action: string) => POST(
    new Request(`http://localhost/api/v1/chats/${chatId}/autonomous-room?action=${action}`, { method: 'POST' }),
    { params: Promise.resolve({ id: chatId }) } as never,
  );
  const KEY = 'autonomousRoomSettings';
  beforeEach(() => {
    getRawDatabase()!.prepare('INSERT OR REPLACE INTO instance_settings ("key", "value") VALUES (?, ?)').run(KEY, '{"dailyTokenBudget": "a');
  });
  afterEach(() => { getRawDatabase()!.prepare('DELETE FROM instance_settings WHERE "key" = ?').run(KEY); });

  it('Resume goes on, and the check before the turn pauses the room and says why', async () => {
    const at = new Date().toISOString();
    await getRepositories().chats.update(chatId, {
      runState: 'paused', runStateMessage: 'manual:paused', currentRunId: '11111111-1111-4111-8111-111111111111', runStartedAt: at, runPausedAt: at,
    } as never);

    expect((await act('resume')).status).toBe(200);
    expect((await room()).runState).toBe('running');
    await turn();

    expect(played).toBe(0);
    expect(await room()).toMatchObject({ runState: 'paused', runStateMessage: 'budget:usage_unreadable' });
    const said = (await getRepositories().chats.getMessages(chatId)).map((message) => (message as { content?: string }).content);
    expect(said).toEqual([expect.stringContaining('could not be read')]);
  });

  it('Start is refused, as before', async () => {
    expect((await act('start')).status).toBe(500);
    expect((await room()).runState ?? 'idle').toBe('idle');
  });
});
