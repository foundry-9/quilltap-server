/**
 * What the server does for the job child is marked open (S13.P29), so that a
 * report of a held event loop can name it: applying a job's writes, by the
 * job's type, and what follows the commit. A result that waits its turn is not
 * marked, since it does nothing yet.
 */

import { handleChildJobResult, settlePostCommitWork } from '../job-dispatcher';
import { withConnectionTurn } from '@/lib/database/connection-turn';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { operationsOpenSince } from '@/lib/process/open-operations';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';
import type { ChildWritePayload } from '../../ipc-types';

// `@/lib/repositories/factory` is already mocked globally in jest.setup.ts.
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({ getRawMountIndexDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn() }));
jest.mock('../processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/instance-settings/raw-sync', () => ({ readInstanceSettingTextSync: () => null, writeInstanceSettingTextSync: () => true }));

/** While set, an event-loop turn that is asked for does not come before it settles. */
let mockTurnsHeldBy: Promise<void> | null = null;
jest.mock('@/lib/database/connection-turn', () => {
  const actual = jest.requireActual<typeof import('@/lib/database/connection-turn')>('@/lib/database/connection-turn');
  return {
    ...actual,
    nextEventLoopTurn: () => (mockTurnsHeldBy ? mockTurnsHeldBy.then(actual.nextEventLoopTurn) : actual.nextEventLoopTurn()),
  };
});

const open = () => operationsOpenSince(performance.now());
/** What was open when each hook after a commit ran. */
const seen: Record<string, string[]> = {};
const mockLook = (hook: string) => { seen[hook] = open(); };

jest.mock('@/lib/memory/recall/archive', () => ({
  invalidateFrozenArchive: () => mockLook('archives'),
  invalidateAllFrozenArchives: () => mockLook('archives'),
}));
jest.mock('@/lib/memory/maintenance/triggers', () => ({
  maybeEnqueueMaintenanceAfterCommit: async () => { mockLook('watermark'); throw new Error('no room in the queue'); },
}));
jest.mock('@/lib/memory/maintenance/ledger', () => ({ recordMaintenanceOutcome: () => mockLook('ledger') }));
jest.mock('@/lib/memory/commonplace-mirror', () => ({
  digestBucketsDeletedByWrites: async () => new Map([['holder-1', new Set(['subject-1'])]]),
  mirrorCommonplaceForDeletedDigests: async () => mockLook('mirror'),
}));

const APPLY_MAINTENANCE = 'apply job writes: MEMORY_MAINTENANCE';
const APPLY_TITLE = 'apply job writes: TITLE_UPDATE';

const writes: ChildWritePayload[] = [{ method: 'memories.updateTierBulk', args: ['holder-1', ['m1'], 'cold'] }];
const repos = {
  memories: { updateTierBulk: jest.fn(), delete: jest.fn(async () => true), create: jest.fn(async () => ({})) },
  backgroundJobs: {
    markCompleted: jest.fn(),
    markFailed: jest.fn(async () => null),
    claimNextJob: jest.fn(async () => null),
    findNextScheduledAt: jest.fn(async () => null),
  },
};

const job = (id: string, type: string) =>
  ({ id, type, payload: { characterId: 'holder-1' }, status: 'PROCESSING', attempts: 1 }) as unknown as BackgroundJob;
const result = (id: string, batch: ChildWritePayload[], extra: Record<string, unknown> = {}) =>
  handleChildJobResult({ type: 'job-result', jobId: id, ok: true, writes: batch, ...extra } as never);
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve)); };

/** Every gate of the test, let go at its end so that a failed one holds up no other. */
const gates: Array<() => void> = [];
/** A step that waits until it is let go. */
function gate() {
  let letGo: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => { letGo = resolve; });
  gates.push(letGo);
  return { wait, letGo };
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const hook of Object.keys(seen)) delete seen[hook];
  repos.memories.updateTierBulk.mockResolvedValue(1);
  repos.backgroundJobs.markCompleted.mockResolvedValue({});
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  for (const db of [getRawDatabase, getRawMountIndexDatabase, getRawLLMLogsDatabase]) {
    jest.mocked(db).mockReturnValue({ exec: jest.fn() } as never);
  }
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null,
    stuckCheckTimer: null,
    wakeTimer: null,
    inFlight: new Map([job('job-a', 'MEMORY_MAINTENANCE'), job('job-b', 'TITLE_UPDATE')].map((j) => [j.id, j])),
    claiming: false,
    running: false,
    maxInFlight: 4,
  };
});

afterEach(async () => {
  gates.splice(0).forEach((letGo) => letGo());
  mockTurnsHeldBy = null;
  await flush();
  await settlePostCommitWork();
  expect(open()).toEqual([]);
});

describe('applying a finished job\'s writes', () => {
  it('is open by the job\'s type while it runs, and one that waits for it is not', async () => {
    const first = gate();
    repos.memories.updateTierBulk.mockImplementationOnce(() => first.wait);
    const a = result('job-a', writes);
    const b = result('job-b', writes);
    await flush();
    expect(open()).toEqual([APPLY_MAINTENANCE]);

    const second = gate();
    repos.memories.updateTierBulk.mockImplementationOnce(() => second.wait);
    first.letGo();
    await a;
    await settlePostCommitWork();
    await flush();
    expect(open()).toEqual([APPLY_TITLE]);
    second.letGo();
    await b;
  });

  it('is open while the job\'s completion is recorded, and gone when the writes fail', async () => {
    let during: string[] = [];
    repos.backgroundJobs.markCompleted.mockImplementation(async () => { during = open(); return {}; });
    await result('job-a', writes);
    expect(during).toEqual([APPLY_MAINTENANCE]);

    repos.memories.updateTierBulk.mockImplementation(async () => { during = open(); throw new Error('disk full'); });
    await settlePostCommitWork();
    await result('job-b', writes);
    expect(during).toEqual([APPLY_TITLE]);
    expect(repos.backgroundJobs.markFailed).toHaveBeenCalled();
    expect(open()).toEqual([]);
  });

  it('marks a job with nothing to write only once it has the queue\'s turn', async () => {
    let during: string[] = [];
    repos.backgroundJobs.markCompleted.mockImplementation(async () => { during = open(); return {}; });
    const turn = gate();
    const holder = withConnectionTurn('main', 'someone else', () => turn.wait);
    const done = result('job-b', []);
    await flush();
    expect(repos.backgroundJobs.markCompleted).not.toHaveBeenCalled();
    expect(open()).toEqual([]);
    turn.letGo();
    await Promise.all([holder, done]);
    expect(during).toEqual([APPLY_TITLE]);
  });

  it('has a fixed word for a job whose type is not known', async () => {
    let during: string[] = [];
    repos.backgroundJobs.markCompleted.mockImplementation(async () => { during = open(); return {}; });
    await result('job-nobody-tracks', writes, { attempts: 1 });
    expect(during).toEqual(['apply job writes: unknown']);
  });
});

describe('what follows a commit', () => {
  /** A result that all four hooks have work for. */
  const resultForAllFour = () => result('job-a', [
    { method: 'memories.delete', args: ['digest-1'] },
    { method: 'memories.create', args: [{ id: 'm9', characterId: 'holder-1' }] },
  ], { result: { characterId: 'holder-1', reason: 'manual', dryRun: false, phases: [] } });
  const eachUnderItsName = {
    archives: ['after a job: frozen archives'],
    watermark: expect.arrayContaining(['after a job: maintenance watermark']),
    ledger: expect.arrayContaining(['after a job: maintenance ledger']),
    mirror: expect.arrayContaining(['after a job: digest mirror']),
  };

  it('is open under a name of its own for each of the four', async () => {
    await resultForAllFour();
    await settlePostCommitWork();
    expect(seen).toEqual(eachUnderItsName);
  });

  it('is not open while it waits for its turn of the event loop', async () => {
    const turn = gate();
    mockTurnsHeldBy = turn.wait;
    await resultForAllFour();
    await flush();
    expect(seen).toEqual({});
    expect(open()).toEqual([]);

    turn.letGo();
    await settlePostCommitWork();
    expect(seen).toEqual(eachUnderItsName);
  });
});
