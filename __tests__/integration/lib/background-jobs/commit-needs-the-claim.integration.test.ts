/**
 * Nothing a job wrote is applied unless the job still holds its row (L073).
 *
 * A job's completion is the first statement of the transaction its writes are
 * applied in. When the row was handed back, deleted or claimed again meanwhile,
 * the completion changes no row and nothing is applied in any database. When the
 * completion or any write fails, the job has not completed and none of its main
 * writes is left.
 *
 * Real SQLite, the real dispatcher and the real queue; only the fork is a
 * stand-in that records what the child is sent.
 */

jest.unmock('@/lib/embedding/embedding-service');
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));
jest.mock('@/lib/memory/maintenance/ledger', () => ({ recordMaintenanceOutcome: jest.fn() }));
jest.mock('@/lib/services/dangerous-content/classifier-switch', () => ({
  maybeSwitchAfterClassification: jest.fn(async () => undefined),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleEmbeddingReindexAll } from '@/lib/background-jobs/handlers/embedding-reindex';
import {
  abandonInFlightJobs,
  dispatcherWake,
  handleChildJobResult,
  resetStuckJobs,
  returnInFlightJobsToQueue,
  settlePostCommitWork,
  stopDispatcher,
} from '@/lib/background-jobs/host/job-dispatcher';
import { sendToChild } from '@/lib/background-jobs/host/processor-host';
import type { ChildJobResultMessage, ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { priorityForLane } from '@/lib/background-jobs/job-lanes';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { syncHelpDocs } from '@/lib/help/help-doc-sync';
import { recordMaintenanceOutcome } from '@/lib/memory/maintenance/ledger';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';
import { maybeSwitchAfterClassification } from '@/lib/services/dangerous-content/classifier-switch';

let instance: RealInstance;
let chatId: string;
let storeId: string;

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('qt-needs-claim', { template: true });
}, 240_000);
afterAll(async () => { await instance?.stop(); });

type NewJob = Parameters<ReturnType<typeof getRepositories>['backgroundJobs']['create']>[0];
const jobs = () => getRepositories().backgroundJobs;

function jobRow(status: 'PROCESSING' | 'PENDING', extra: Partial<NewJob> = {}): NewJob {
  const claimed = status === 'PROCESSING';
  return {
    type: 'TITLE_UPDATE', status, payload: { chatId, connectionProfileId: 'desk', currentInterchange: 3 }, priority: priorityForLane('backfill'),
    attempts: claimed ? 1 : 0, maxAttempts: 3, lastError: null,
    scheduledAt: new Date(Date.now() - 1_000).toISOString(),
    startedAt: claimed ? new Date().toISOString() : null, completedAt: null, ...extra,
  };
}

/** The dispatcher as it is while `inFlight` run in the child. It claims nothing unless `running`. */
function dispatcherWith(inFlight: BackgroundJob[], extra: Partial<NonNullable<typeof globalThis.__quilltapJobDispatcher>> = {}): void {
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null, stuckCheckTimer: null, wakeTimer: null,
    inFlight: new Map(inFlight.map(job => [job.id, job])),
    claiming: false, running: false, maxInFlight: 4,
    applyChain: Promise.resolve(), postCommitWork: new Set(), orphansReset: true, ...extra,
  };
}

/** A write to each of the three databases. */
const everywhere = (): ChildWritePayload[] => [
  { method: 'chats.update', args: [chatId, { title: 'written' }] },
  { method: 'docMountPoints.update', args: [storeId, { name: `written ${storeId}` }] },
  { method: 'logEntries.create', args: [{ message: 'written', chatId, characterId: null }] },
];
const refusedStoreWrite = (): ChildWritePayload => ({ method: 'docMountPoints.create', args: [{ name: 7 }] });
const succeeded = (job: BackgroundJob, writes: ChildWritePayload[], extra: Partial<ChildJobResultMessage> = {}): ChildJobResultMessage =>
  ({ type: 'job-result', jobId: job.id, ok: true, attempts: job.attempts, writes, ...extra });

async function rowOf(job: BackgroundJob): Promise<string> {
  const row = await jobs().findById(job.id);
  return row ? `${row.status}/${row.attempts}` : 'gone';
}
async function landed() {
  return {
    main: (await getRepositories().chats.findById(chatId))?.title === 'written',
    mountIndex: (await getRepositories().docMountPoints.findById(storeId))?.name === `written ${storeId}`,
    llmLogs: (getRawLLMLogsDatabase()!.prepare('SELECT COUNT(*) AS n FROM log_entries WHERE chatId = ?').get(chatId) as { n: number }).n > 0,
  };
}
const NOTHING = { main: false, mountIndex: false, llmLogs: false };
const EVERYTHING = { main: true, mountIndex: true, llmLogs: true };
const timesSent = (job: BackgroundJob): number =>
  jest.mocked(sendToChild).mock.calls.filter(([msg]) => msg.type === 'job' && msg.job.id === job.id).length;
const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
async function settle(): Promise<void> {
  await settlePostCommitWork();
  await pause(150);
}

beforeEach(async () => {
  getRawDatabase()!.exec('DELETE FROM background_jobs');
  const repos = getRepositories();
  chatId = (await repos.chats.create({ title: 'untouched', participants: [], tags: [], contextSummary: null } as never)).id;
  storeId = (await repos.docMountPoints.create({
    name: `untouched ${randomUUID()}`, basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true, scanStatus: 'idle', fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  jest.mocked(sendToChild).mockReset().mockReturnValue(true);
  jest.mocked(recordMaintenanceOutcome).mockClear();
  jest.mocked(maybeSwitchAfterClassification).mockReset();
});
afterEach(async () => {
  stopDispatcher();
  await settle();
  jest.restoreAllMocks();
  globalThis.__quilltapJobDispatcher = undefined;
});

describe('a result whose job is no longer its own', () => {
  const handBacks: Array<[string, (job: BackgroundJob) => Promise<unknown>, string]> = [
    ['Stop Queue handed it back', () => abandonInFlightJobs('The Tasks Queue was stopped before the job finished'), 'FAILED/1'],
    ['a crash handed it back', job => abandonInFlightJobs('Background-job child exited', [job.id]), 'FAILED/1'],
    ['a development restart returned it', () => returnInFlightJobsToQueue('code change'), 'PENDING/0'],
  ];

  describe.each([['names its attempt', {}], ['names no attempt', { attempts: undefined }]])('and that %s', (_name, extra) => {
    it.each(handBacks)('applies nothing after %s', async (_how, handBack, after) => {
      const job = await jobs().create(jobRow('PROCESSING'));
      dispatcherWith([job]);
      await handBack(job);

      await handleChildJobResult(succeeded(job, everywhere(), extra));

      expect(await landed()).toEqual(NOTHING);
      expect(await rowOf(job)).toBe(after);
    });
  });

  it.each([
    ['handed back as failed', () => abandonInFlightJobs('The Tasks Queue was stopped'), 'FAILED/1'],
    ['returned to the queue', () => returnInFlightJobsToQueue('code change'), 'PENDING/0'],
  ])('applies nothing while several are being %s', async (_how, handBack, after) => {
    const running = await Promise.all([1, 2, 3].map(() => jobs().create(jobRow('PROCESSING'))));
    dispatcherWith(running);

    const handedBack = handBack();
    await handleChildJobResult(succeeded(running[2], everywhere()));
    await handedBack;

    expect(await landed()).toEqual(NOTHING);
    expect(await rowOf(running[2])).toBe(after);
  });

  it.each(['TITLE_UPDATE', 'AUTONOMOUS_ROOM_TURN'] as const)('applies nothing when its row was deleted (%s)', async type => {
    const job = await jobs().create(jobRow('PROCESSING', { type, payload: { chatId, runId: randomUUID() } }));
    dispatcherWith([job]);
    await jobs().delete(job.id);

    await handleChildJobResult(succeeded(job, everywhere()));

    expect(await landed()).toEqual(NOTHING);
    expect(await rowOf(job)).toBe('gone');
  });

  it('is followed by nothing either, when the job wrote nothing', async () => {
    const summary = { characterId: randomUUID(), reason: 'manual', dryRun: false, phases: [] };
    const make = () => jobs().create(jobRow('PROCESSING', { type: 'MEMORY_MAINTENANCE', payload: { characterId: summary.characterId } }));
    const [lost, held] = [await make(), await make()];
    dispatcherWith([lost, held]);
    await jobs().delete(lost.id);

    await handleChildJobResult(succeeded(lost, [], { result: summary }));
    await settle();
    expect(recordMaintenanceOutcome).not.toHaveBeenCalled();

    await handleChildJobResult(succeeded(held, [], { result: summary }));
    await settle();
    expect(recordMaintenanceOutcome).toHaveBeenCalledTimes(1);
    expect(await rowOf(held)).toBe('COMPLETED/1');
  });
});

describe('completion and the writes land together', () => {
  it.each(['TITLE_UPDATE', 'AUTONOMOUS_ROOM_TURN'] as const)('all of them, in every database (%s)', async type => {
    const job = await jobs().create(jobRow('PROCESSING', { type, payload: { chatId, runId: randomUUID() } }));
    dispatcherWith([job]);
    await handleChildJobResult(succeeded(job, everywhere()));
    expect(await landed()).toEqual(EVERYTHING);
    expect(await rowOf(job)).toBe('COMPLETED/1');
  });

  it.each(['TITLE_UPDATE', 'AUTONOMOUS_ROOM_TURN'] as const)('a completion that raises leaves no write behind (%s)', async type => {
    const job = await jobs().create(jobRow('PROCESSING', { type, payload: { chatId, runId: randomUUID() } }));
    dispatcherWith([job]);
    getRawDatabase()!.exec(`CREATE TRIGGER no_completion BEFORE UPDATE ON background_jobs WHEN NEW.status = 'COMPLETED'
      BEGIN SELECT RAISE(ABORT, 'the completion was refused'); END`);
    try {
      await handleChildJobResult(succeeded(job, everywhere()));
    } finally {
      getRawDatabase()!.exec('DROP TRIGGER no_completion');
    }
    expect(await landed()).toEqual(NOTHING);
    expect(await rowOf(job)).toBe('FAILED/1');
  });

  it('a store write that fails leaves the job failed and its main writes undone', async () => {
    const job = await jobs().create(jobRow('PROCESSING'));
    dispatcherWith([job]);
    await handleChildJobResult(succeeded(job, [...everywhere(), refusedStoreWrite()]));
    expect(await landed()).toEqual(NOTHING);
    expect(await rowOf(job)).toBe('FAILED/1');
  });

  it('a room\'s turn is kept when its store writes fail', async () => {
    const job = await jobs().create(jobRow('PROCESSING', { type: 'AUTONOMOUS_ROOM_TURN', payload: { chatId, runId: randomUUID() }, maxAttempts: 1 }));
    dispatcherWith([job]);
    await handleChildJobResult(succeeded(job, [...everywhere(), refusedStoreWrite()]));
    expect(await landed()).toEqual({ main: true, mountIndex: false, llmLogs: true });
    expect(await rowOf(job)).toBe('COMPLETED/1');
  });
});

describe('a result that waits to be applied', () => {
  it.each([[3, 'the first of three attempts'], [1, 'the last attempt']])(
    'is not taken for a stuck job (%i: %s)',
    async maxAttempts => {
      const before = await jobs().create(jobRow('PROCESSING'));
      const slow = await jobs().create(jobRow('PROCESSING', {
        maxAttempts, startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
      }));
      dispatcherWith([before, slow], { running: true });
      // The apply before it is held in its follow-up work, which has no turn on the connection.
      let letGo: () => void = () => {};
      const held = new Promise<void>(resolve => { letGo = resolve; });
      jest.mocked(maybeSwitchAfterClassification).mockImplementationOnce((async () => { await held; }) as never);
      const verdict = {
        isDangerousChat: true, dangerScore: 0.9, dangerCategories: [],
        dangerClassifiedAt: new Date().toISOString(), dangerClassifiedAtMessageCount: 1,
      };
      const first = handleChildJobResult(succeeded(before, [{ method: 'chats.setDangerClassification', args: [chatId, verdict, null] }]));
      const second = handleChildJobResult(succeeded(slow, everywhere()));
      await pause(50);
      expect(maybeSwitchAfterClassification).toHaveBeenCalledTimes(1);

      const swept = await resetStuckJobs(10);
      const duringTheWait = await rowOf(slow);
      letGo();
      await Promise.all([first, second]);
      await settle();

      expect({ swept, duringTheWait, after: await rowOf(slow) })
        .toEqual({ swept: 0, duringTheWait: 'PROCESSING/1', after: 'COMPLETED/1' });
      expect(await landed()).toEqual(EVERYTHING);
      expect(timesSent(slow)).toBe(0);
    },
  );

  it('and once its outcome is recorded, a row left running is swept again', async () => {
    const job = await jobs().create(jobRow('PROCESSING', { startedAt: new Date(Date.now() - 11 * 60_000).toISOString() }));
    dispatcherWith([job]);
    await handleChildJobResult(succeeded(job, everywhere()));
    getRawDatabase()!.prepare("UPDATE background_jobs SET status = 'PROCESSING' WHERE id = ?").run(job.id);
    expect(await resetStuckJobs(10)).toBe(1);
  });
});

describe('the claim loop', () => {
  it('spends no attempt of the waiting jobs while there is no child', async () => {
    const waiting = await Promise.all([1, 2, 3].map(() => jobs().create(jobRow('PENDING'))));
    dispatcherWith([], { running: true, childIsThere: () => false });
    jest.mocked(sendToChild).mockReturnValue(false);

    dispatcherWake();
    await settle();

    expect(await Promise.all(waiting.map(rowOf))).toEqual(['PENDING/0', 'PENDING/0', 'PENDING/0']);
  });

  it('claims nothing when it is stopped while it waits for the start-up pass', async () => {
    const job = await jobs().create(jobRow('PENDING'));
    let letGo: () => void = () => {};
    dispatcherWith([], { running: true, laneNormalization: new Promise<void>(resolve => { letGo = resolve; }) });
    dispatcherWake();
    stopDispatcher();
    letGo();
    await settle();
    expect(await rowOf(job)).toBe('PENDING/0');
    expect(timesSent(job)).toBe(0);
  });

  it('arms no wake-up when it is stopped while it looks for the next retry', async () => {
    dispatcherWith([], { running: true });
    jest.spyOn(jobs(), 'findNextScheduledAt').mockImplementation(async () => {
      stopDispatcher();
      return new Date(Date.now() + 60_000).toISOString();
    });
    dispatcherWake();
    await settle();
    expect(globalThis.__quilltapJobDispatcher?.wakeTimer).toBeNull();
  });
});

describe('two full re-embeddings that ran at once', () => {
  const newDefault = async () => {
    const { id } = await getRepositories().embeddingProfiles.create({
      name: `Vectors ${randomUUID()}`, provider: 'OLLAMA', modelName: 'm', baseUrl: 'http://localhost:11434', isDefault: true, tags: [],
    } as never);
    await getRepositories().embeddingProfiles.makeDefault(id);
    return id;
  };
  const reindexOf = async (profileId: string, minutesAgo: number) => {
    const job = await jobs().create(jobRow('PROCESSING', { type: 'EMBEDDING_REINDEX_ALL', payload: { profileId, scope: 'all' } }));
    getRawDatabase()!.prepare('UPDATE background_jobs SET "createdAt" = ? WHERE id = ?')
      .run(new Date(Date.now() - minutesAgo * 60_000).toISOString(), job.id);
    return (await jobs().findById(job.id))!;
  };
  /** Run the handler as the child does, and answer what it would send. */
  async function writesOf(job: BackgroundJob): Promise<ChildWritePayload[]> {
    process.env.QUILLTAP_JOB_CHILD = '1';
    _resetRepositoriesForTesting();
    try {
      return structuredClone(await runWithJobScope(job.id, async () => {
        await handleEmbeddingReindexAll(job);
        return flushPendingWrites();
      }));
    } finally {
      delete process.env.QUILLTAP_JOB_CHILD;
      _resetRepositoriesForTesting();
    }
  }
  const embeddingJobs = () => (getRawDatabase()!
    .prepare(`SELECT "id", json_extract("payload", '$.profileId') AS profileId FROM background_jobs WHERE type = 'EMBEDDING_GENERATE' ORDER BY id`)
    .all() as Array<{ id: string; profileId: string }>);

  it.each([
    ['for the same profile', false],
    ['the default having changed after the older one asked', true],
  ])('leave only the newer one\'s jobs when the older ends last: %s', async (_name, changes) => {
    // As every start does. Both jobs would otherwise make the help pages, and the older one's batch fail on them.
    await syncHelpDocs();
    await getRepositories().memories.create({
      characterId: randomUUID(), content: 'Keeps the charts dry.', summary: 'The charts', keywords: [], tags: [], importance: 0.5,
      source: 'MANUAL', aboutCharacterId: null,
    } as never);
    const first = await newDefault();
    const older = await reindexOf(first, 5);
    const olderWrites = await writesOf(older);
    const second = changes ? await newDefault() : first;
    const newer = await reindexOf(second, 1);
    const newerWrites = await writesOf(newer);
    dispatcherWith([older, newer]);

    await handleChildJobResult(succeeded(newer, newerWrites));
    const queued = embeddingJobs();
    expect(queued.length).toBeGreaterThan(0);
    await handleChildJobResult(succeeded(older, olderWrites));

    expect(embeddingJobs()).toEqual(queued);
    expect(new Set(queued.map(job => job.profileId))).toEqual(new Set([second]));
    expect(await rowOf(older)).toBe('gone');
  });
});

