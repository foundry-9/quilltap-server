/**
 * A room whose turn is still being written counts as busy, whatever its run
 * state says: a disguise change and a summary rebuild are refused, and write
 * nothing. Only a turn that a handler has counts, so a job that a stopped
 * server left behind does not keep a room busy. A real instance, with real job
 * rows.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));
// An ES module the opening's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { whileLocked } from '../../../helpers/locked-database';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import {
  abandonInFlightJobs, dispatcherWake, getInFlightJobIds, handBackAgain, handBackWhenAsked, handleChildJobResult, resetStuckJobs, settlePostCommitWork, startDispatcher, stopDispatcher,
} from '@/lib/background-jobs/host/job-dispatcher';
import { whatKeepsRoomBusy } from '@/lib/chat/room-busy';
import { withAsyncTransaction } from '@/lib/database/async-transaction';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { createDisguise } from '@/lib/disguises/item-mutations';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import {
  changeDisguise, putOnDisguise, refreshDisguise, setDisguiseAudience, takeOffDisguise,
} from '@/lib/disguises/wear';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJobStatus, BackgroundJobType } from '@/lib/schemas/types';
import { pauseAutonomousRoom, resumeAutonomousRoom, stopAutonomousRoom } from '@/lib/services/chat-message/autonomous-room.service';
import { handleDisguise } from '@/server/routes/v1/chats/[id]/actions/disguise';
import { handleRebuildSummary } from '@/server/routes/v1/chats/[id]/actions/rebuild-summary';

const STILL_FINISHING = 'The room is still finishing a turn. Try again in a moment.';

let instance: RealInstance | undefined;
let profileId: string;
let hesper: string;
let tobiah: string;
let orlov: { mountPointId: string; path: string };
let stranger: { mountPointId: string; path: string };

/** The dispatcher's own logger, made as its module loads. */
const dispatcherLog = jest.mocked(logger.child).mock.results[
  jest.mocked(logger.child).mock.calls.findIndex(([about]) => (about as { module?: string }).module === 'jobs:dispatcher')
].value as typeof logger;

const repos = () => getRepositories();
const db = () => getRawDatabase()!;
const context = () => ({ user: { id: SINGLE_USER_ID }, repos: repos() }) as never;
const chatOf = async (chatId: string) => (await repos().chats.findById(chatId))!;
const seatId = async (chatId: string) => (await chatOf(chatId)).participants.find((p) => p.characterId === hesper)!.id;

beforeAll(async () => {
  instance = await startRealInstance('room-still-finishing', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  profileId = (await repos().connections.create({ name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {} } as never)).id;
  const make = async (name: string) => (await repos().characters.create({ name, description: 'Of the company.' } as never)).id;
  hesper = await make('Hesper');
  tobiah = await make('Tobiah');
  const shelf = (await resolveDisguiseLocation('general', null as never, repos(), { ensure: true }))!;
  await createDisguise(shelf, { name: 'Count Orlov' } as never);
  await createDisguise(shelf, { name: 'The Stranger' } as never);
  orlov = { mountPointId: shelf.mountPointId, path: 'Disguises/Count Orlov.md' };
  stranger = { mountPointId: shelf.mountPointId, path: 'Disguises/The Stranger.md' };
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(() => { db().prepare('DELETE FROM background_jobs').run(); });

/** A running room of two, with a summary. */
async function room(): Promise<string> {
  const now = new Date().toISOString();
  const seat = (characterId: string, displayOrder: number) => ({
    id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId,
    status: 'active', isActive: true, displayOrder, hasHistoryAccess: true, createdAt: now, updatedAt: now,
  });
  const { id } = await repos().chats.create({ title: 'The Long Lamp', participants: [seat(hesper, 0), seat(tobiah, 1)] } as never);
  await repos().chats.update(id, {
    chatType: 'autonomous', runState: 'running', currentRunId: crypto.randomUUID(), runStartedAt: now, contextSummary: 'So far.',
  } as never);
  return id;
}

const turnJob = async (chatId: string, status: BackgroundJobStatus = 'PROCESSING', type: BackgroundJobType = 'AUTONOMOUS_ROOM_TURN') =>
  (await repos().backgroundJobs.create({
    type, status, payload: { chatId, runId: (await chatOf(chatId)).currentRunId ?? crypto.randomUUID() },
    attempts: status === 'PENDING' ? 0 : 1, maxAttempts: 1, priority: 0, scheduledAt: new Date().toISOString(), startedAt: new Date().toISOString(),
  } as never)).id;

/** A room paused while one of its turns is being written. */
async function pausedMidTurn(): Promise<string> {
  const chatId = await room();
  await turnJob(chatId);
  expect(await pauseAutonomousRoom(chatId)).toEqual({ ok: true });
  return chatId;
}

const putOn = async (chatId: string) =>
  putOnDisguise({ userId: SINGLE_USER_ID, chatId, participantId: await seatId(chatId), disguise: orlov, dress: false });
/** Everything a change of face or a rebuild would write for the chat. */
const written = (chatId: string) => ({
  ledger: db().prepare('SELECT * FROM chat_disguise_timeline WHERE chatId = ? ORDER BY createdAt').all(chatId),
  lines: db().prepare('SELECT * FROM chat_messages WHERE chatId = ? ORDER BY createdAt').all(chatId),
  chat: db().prepare('SELECT * FROM chats WHERE id = ?').get(chatId),
  jobs: db().prepare('SELECT * FROM background_jobs ORDER BY createdAt, id').all(),
});
const TURN_IN_PROGRESS = { name: 'WearRefusal', code: 'TURN_IN_PROGRESS', status: 409, message: STILL_FINISHING };

const ask = (body: object) => ({ json: async () => body }) as never;
const jobsAre = (status: BackgroundJobStatus) => { db().prepare('UPDATE background_jobs SET status = ?').run(status); };
const rebuild = async (chatId: string) => {
  const res = await handleRebuildSummary(chatId, await chatOf(chatId), context());
  return { status: res.status, error: (await res.json() as { error?: string }).error };
};

describe('a turn is still being written', () => {
  it('refuses a disguise in a room paused during it, and writes nothing', async () => {
    const chatId = await pausedMidTurn();
    const before = written(chatId);
    await expect(putOn(chatId)).rejects.toMatchObject(TURN_IN_PROGRESS);
    expect(written(chatId)).toEqual(before);

    jobsAre('COMPLETED');
    expect((await putOn(chatId)).row.disguiseName).toBe('Count Orlov');
  });

  it('refuses every operation on a face, through the route, with a sentence and a code', async () => {
    const chatId = await room();
    await pauseAutonomousRoom(chatId);
    await putOn(chatId);
    await turnJob(chatId);
    const before = written(chatId);
    const base = { userId: SINGLE_USER_ID, chatId, participantId: await seatId(chatId) };
    for (const operation of [
      () => putOnDisguise({ ...base, disguise: stranger }),
      () => changeDisguise({ ...base, disguise: stranger }),
      () => takeOffDisguise(base),
      () => refreshDisguise(base),
      () => setDisguiseAudience({ ...base, knownTo: 'everyone' }),
    ]) await expect(operation()).rejects.toMatchObject(TURN_IN_PROGRESS);

    const res = await handleDisguise(ask({ participantId: base.participantId, op: 'take-off' }), chatId, context());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: STILL_FINISHING, code: 'TURN_IN_PROGRESS' });
    expect(written(chatId)).toEqual(before);
  });

  it('refuses the rebuild of the summary, and writes nothing', async () => {
    const chatId = await pausedMidTurn();
    const before = written(chatId);
    expect(await rebuild(chatId)).toEqual({ status: 409, error: STILL_FINISHING });
    expect(written(chatId)).toEqual(before);

    jobsAre('COMPLETED');
    expect((await rebuild(chatId)).status).toBe(200);
    expect((await chatOf(chatId)).contextSummary ?? null).toBeNull();
  });

  it('counts after a Stop, and after the room became an ordinary chat', async () => {
    const chatId = await room();
    await turnJob(chatId);
    await stopAutonomousRoom(chatId);
    await expect(putOn(chatId)).rejects.toMatchObject(TURN_IN_PROGRESS);
    await repos().chats.update(chatId, { chatType: 'salon', runState: null } as never);
    await expect(putOn(chatId)).rejects.toMatchObject(TURN_IN_PROGRESS);
    expect(await rebuild(chatId)).toEqual({ status: 409, error: STILL_FINISHING });
  });

  it('says to pause the room when it runs, as before, with a turn at work or none', async () => {
    const chatId = await room();
    await expect(putOn(chatId)).rejects.toMatchObject({ code: 'RUN_IN_PROGRESS' });
    await turnJob(chatId);
    await expect(putOn(chatId)).rejects.toMatchObject({ code: 'RUN_IN_PROGRESS' });
    await pauseAutonomousRoom(chatId);
    expect(await resumeAutonomousRoom(chatId, SINGLE_USER_ID)).toMatchObject({ ok: true });
    expect(await rebuild(chatId)).toEqual({ status: 409, error: 'Pause the room before rebuilding its summary.' });
  });
});

describe('what does not keep a room busy', () => {
  it.each(['PENDING', 'FAILED', 'HELD', 'PAUSED', 'COMPLETED', 'DEAD'] as const)('a turn job that is %s', async (status) => {
    const chatId = await room();
    await turnJob(chatId, status);
    await pauseAutonomousRoom(chatId);
    expect((await putOn(chatId)).row.disguiseName).toBe('Count Orlov');
  });

  it('a turn of another room, another job of this one, or a job whose payload cannot be read', async () => {
    const chatId = await room();
    await pauseAutonomousRoom(chatId);
    await turnJob(await room());
    await turnJob(chatId, 'PROCESSING', 'CONTEXT_SUMMARY');
    const broken = await turnJob(chatId);
    db().prepare('UPDATE background_jobs SET payload = ? WHERE id = ?').run('{"chatId":', broken);
    expect((await putOn(chatId)).row.disguiseName).toBe('Count Orlov');
  });

  it('a turn that a stopped server left at work, once the next start has given it up', async () => {
    const chatId = await pausedMidTurn();
    await expect(putOn(chatId)).rejects.toMatchObject(TURN_IN_PROGRESS);
    // Nothing is claimed: there is no child.
    startDispatcher(() => false);
    try {
      for (let i = 0; i < 400 && written(chatId).jobs.some((job) => (job as { status: string }).status === 'PROCESSING'); i++) {
        await new Promise((resolve) => { setTimeout(resolve, 5); });
      }
    } finally {
      stopDispatcher();
    }
    expect(written(chatId).jobs).toEqual([expect.objectContaining({ status: 'DEAD' })]);
    expect((await putOn(chatId)).row.disguiseName).toBe('Count Orlov');
  });

  it('a turn that nobody has at work, once the sweep for stuck jobs has come by', async () => {
    const chatId = await pausedMidTurn();
    db().prepare('UPDATE background_jobs SET startedAt = ?').run(new Date(Date.now() - 11 * 60_000).toISOString());
    expect(await resetStuckJobs()).toBe(1);
    expect((await putOn(chatId)).row.disguiseName).toBe('Count Orlov');
  });
});

describe('a turn whose child has gone', () => {
  const statusOf = (id: string) =>
    (db().prepare('SELECT status FROM background_jobs WHERE id = ?').get(id) as { status: string }).status;
  const until = async (what: string, yes: () => boolean) => {
    for (let i = 0; i < 400 && !yes(); i++) await new Promise((resolve) => { setTimeout(resolve, 5); });
    if (!yes()) throw new Error(`Never came: ${what}`);
  };
  /** A room paused while the real dispatcher has its turn at work. */
  async function claimedTurn(): Promise<{ chatId: string; job: string }> {
    const chatId = await room();
    const job = await turnJob(chatId, 'PENDING');
    startDispatcher(() => true);
    dispatcherWake();
    await until('the claim', () => getInFlightJobIds().includes(job));
    await pauseAutonomousRoom(chatId);
    return { chatId, job };
  }
  /** Claims go through; a job that is failed or given up is refused, as by a locked database. */
  const refuseHandBacks = () => {
    db().exec("CREATE TRIGGER refuse_it BEFORE UPDATE OF status ON background_jobs WHEN NEW.status IN ('FAILED', 'DEAD') BEGIN SELECT RAISE(ABORT, 'refused by the test'); END");
  };
  /** Stop Queue, or a crash: the claim loop stops and the job is handed back, which the database refuses. */
  async function goneAndNotHandedBack(): Promise<{ chatId: string; job: string }> {
    const turn = await claimedTurn();
    stopDispatcher();
    refuseHandBacks();
    try {
      await abandonInFlightJobs('The queue was stopped');
    } finally {
      db().exec('DROP TRIGGER refuse_it');
    }
    expect(statusOf(turn.job)).toBe('PROCESSING');
    await expect(putOn(turn.chatId)).rejects.toMatchObject(TURN_IN_PROGRESS);
    return turn;
  }
  beforeEach(() => { globalThis.__quilltapJobDispatcher = undefined; });
  afterEach(async () => {
    stopDispatcher();
    await settlePostCommitWork();
    globalThis.__quilltapJobDispatcher = undefined;
  });

  it('is handed back by the next start of the queue, when that could not be written at first', async () => {
    const { chatId, job } = await goneAndNotHandedBack();
    startDispatcher(() => true);
    await until('the hand-back', () => statusOf(job) !== 'PROCESSING');
    expect(statusOf(job)).toBe('DEAD');
    expect((await putOn(chatId)).row.disguiseName).toBe('Count Orlov');
  });

  it('is handed back with no claim loop, when it has given up on the child', async () => {
    const { chatId, job } = await goneAndNotHandedBack();
    await handBackAgain();
    expect(statusOf(job)).toBe('DEAD');
    expect((await putOn(chatId)).row.disguiseName).toBe('Count Orlov');
  });

  it('is not failed when it has been claimed again since', async () => {
    const { job } = await goneAndNotHandedBack();
    // Another way back to the queue, which starts its attempts again.
    db().prepare("UPDATE background_jobs SET status = 'PENDING', attempts = 0 WHERE id = ?").run(job);
    refuseHandBacks();
    try {
      startDispatcher(() => true);
      dispatcherWake();
      await until('the second claim', () => getInFlightJobIds().includes(job));
    } finally {
      db().exec('DROP TRIGGER refuse_it');
    }
    stopDispatcher();
    startDispatcher(() => true);
    await globalThis.__quilltapJobDispatcher!.laneNormalization;
    expect(statusOf(job)).toBe('PROCESSING');
  });

  it('is handed back when a late result of an older attempt came meanwhile', async () => {
    const { job } = await claimedTurn();
    stopDispatcher();
    db().prepare('UPDATE background_jobs SET maxAttempts = 2 WHERE id = ?').run(job);
    await abandonInFlightJobs('The queue was stopped');
    expect(statusOf(job)).toBe('FAILED');
    db().prepare('UPDATE background_jobs SET scheduledAt = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), job);
    startDispatcher(() => true);
    dispatcherWake();
    await until('the second claim', () => getInFlightJobIds().includes(job));
    stopDispatcher();
    refuseHandBacks();
    try {
      await abandonInFlightJobs('The queue was stopped');
    } finally {
      db().exec('DROP TRIGGER refuse_it');
    }
    await handleChildJobResult({ type: 'job-result', jobId: job, ok: false, attempts: 1, writes: [], error: { message: 'late' } } as never);
    expect(statusOf(job)).toBe('PROCESSING');

    startDispatcher(() => true);
    await globalThis.__quilltapJobDispatcher!.laneNormalization;
    expect(statusOf(job)).toBe('DEAD');
  });

  describe('and the database goes on refusing the hand-back', () => {
    const errorLines = () => [logger.error, dispatcherLog.error].reduce((n, log) => n + jest.mocked(log).mock.calls.length, 0);
    /** That many jobs at work nowhere, whose failure could not be written. */
    async function owed(count: number): Promise<string[]> {
      const jobs: string[] = [];
      const chatId = await room();
      for (let i = 0; i < count; i++) jobs.push(await turnJob(chatId));
      refuseHandBacks();
      try {
        for (const jobId of jobs) {
          await expect(handleChildJobResult({ type: 'job-result', jobId, ok: false, attempts: 1, writes: [], error: { message: 'gone' } } as never)).rejects.toThrow('refused');
        }
      } finally {
        db().exec('DROP TRIGGER refuse_it');
      }
      jest.mocked(logger.error).mockClear();
      jest.mocked(dispatcherLog.error).mockClear();
      return jobs;
    }

    it('waits for a locked database once, whatever is owed and however often it is asked, and hands all back later', async () => {
      const jobs = await owed(4);
      const now = jest.spyOn(performance, 'now');
      const write = jest.spyOn(repos().backgroundJobs, 'markFailed');
      try {
        await whileLocked('main', async () => {
          db().pragma('busy_timeout = 200');
          const began = Date.now();
          await Promise.all([handBackWhenAsked(), handBackWhenAsked()]);
          await handBackWhenAsked();
          expect(Date.now() - began).toBeLessThan(600);
        });
        expect(write).toHaveBeenCalledTimes(1);
        expect(jobs.map(statusOf)).toEqual(Array(4).fill('PROCESSING'));

        // Unlocked, but the minute is not over.
        await handBackWhenAsked();
        expect(write).toHaveBeenCalledTimes(1);
        const later = performance.now() + 60_001;
        now.mockImplementation(() => later);
        await handBackWhenAsked();
        expect(jobs.map(statusOf)).toEqual(Array(4).fill('DEAD'));
      } finally {
        now.mockRestore();
        write.mockRestore();
      }
    });

    it('a start of the queue does not wait out the minute', async () => {
      const [job] = await owed(1);
      await whileLocked('main', () => handBackWhenAsked());
      startDispatcher(() => true);
      await globalThis.__quilltapJobDispatcher!.laneNormalization;
      startDispatcher(() => true);
      await handBackAgain();
      expect(statusOf(job)).toBe('DEAD');
    });

    it('shares one pass between asks made together', async () => {
      await owed(1);
      expect(handBackWhenAsked()).toBe(handBackWhenAsked());
    });

    it('goes past a row that is refused for itself, and says so in one line, not once for each ask', async () => {
      const [bad, worse, good] = await owed(3);
      db().exec(`CREATE TRIGGER refuse_two BEFORE UPDATE OF status ON background_jobs WHEN OLD.id IN ('${bad}', '${worse}') BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`);
      try {
        for (let i = 0; i < 50; i++) await handBackWhenAsked();
      } finally {
        db().exec('DROP TRIGGER refuse_two');
      }
      expect([bad, worse, good].map(statusOf)).toEqual(['PROCESSING', 'PROCESSING', 'DEAD']);
      expect(jest.mocked(dispatcherLog.error).mock.calls).toEqual([
        [expect.any(String), expect.objectContaining({ refused: 2, stillOwed: 2 })],
      ]);
      // That one, and the database layer's own two for each of the two writes.
      expect(errorLines()).toBe(5);
    });
  });

  it('is left alone by a second start while it is still at work', async () => {
    const { chatId, job } = await claimedTurn();
    stopDispatcher();
    startDispatcher(() => true);
    await globalThis.__quilltapJobDispatcher!.laneNormalization;
    await handBackAgain();
    expect(statusOf(job)).toBe('PROCESSING');
    await expect(putOn(chatId)).rejects.toMatchObject(TURN_IN_PROGRESS);
  });
});

describe('the reads', () => {
  it.each([
    ['the job queue', /SELECT "id" FROM "background_jobs"/],
    ['the chat', /FROM "chats"/],
  ])('refuse when %s cannot be read, and write nothing', async (_what, statement) => {
    const chatId = await pausedMidTurn();
    const before = written(chatId);
    const disguised = await whileReadsFail(db(), (sql) => statement.test(sql), async () => putOn(chatId), _what === 'the chat' ? 2 : 1);
    expect(disguised.hits).toBeGreaterThan(0);
    expect(disguised.error).toMatchObject({ code: 'READ_FAILED' });
    expect(written(chatId)).toEqual(before);
  });

  it('wait for a turn whose writes are being applied, and then see all of them', async () => {
    const chatId = await pausedMidTurn();
    let halfway!: () => void;
    let goOn!: () => void;
    const isHalfway = new Promise<void>((resolve) => { halfway = resolve; });
    const mayGoOn = new Promise<void>((resolve) => { goOn = resolve; });
    // As the dispatcher applies a turn: completed first, then what it wrote.
    const applying = withAsyncTransaction('main', 'apply a turn', async () => {
      jobsAre('COMPLETED');
      halfway();
      await mayGoOn;
      db().prepare("UPDATE chats SET title = 'After the turn' WHERE id = ?").run(chatId);
    });
    await isHalfway;
    let answered = false;
    const asked = whatKeepsRoomBusy(chatId).then((busy) => { answered = true; return busy; });
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect(answered).toBe(false);
    goOn();
    await applying;
    expect(await asked).toBeNull();
    expect((await chatOf(chatId)).title).toBe('After the turn');
  });
});
