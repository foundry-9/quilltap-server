/**
 * The job child's part of process shutdown (#411).
 *
 * The host used to answer SIGTERM itself: tell the child to stop, and kill it
 * five seconds later — while the database client, on the same signal, closed
 * the databases at once. A job that finished during the child's drain sent its
 * results to a parent with nothing open to write them to. The host is now one
 * of the process lifecycle's shutdown drains, and the drain resolves only when
 * the child has gone AND the parent has finished applying what it sent, which
 * is what lets the teardown close the databases after it.
 */

import { EventEmitter } from 'events';
import { logger } from '@/lib/logger';
import {
  CHILD_DRAIN_TIMEOUT_MS,
  drainJobChildForShutdown,
  ensureProcessorRunning,
} from '../processor-host';
import { dispatchHostRpc } from '../host-rpc-dispatcher';
import { abandonInFlightJobs, applyAlwaysWrite, stopDispatcher, handleChildJobResult, settlePostCommitWork } from '../job-dispatcher';

const mockFork = jest.fn();
jest.mock('child_process', () => ({
  fork: (...args: unknown[]) => mockFork(...args),
}));
jest.mock('../job-dispatcher', () => ({
  startDispatcher: jest.fn(),
  stopDispatcher: jest.fn(),
  dispatcherWake: jest.fn(),
  getDispatcherSnapshot: jest.fn(() => ({ inFlight: 1 })),
  handleChildJobResult: jest.fn(),
  applyAlwaysWrite: jest.fn(async () => undefined),
  abandonInFlightJobs: jest.fn(async () => 0),
  getInFlightJobIds: jest.fn(() => []),
  settlePostCommitWork: jest.fn(async () => undefined),
}));
jest.mock('../host-rpc-dispatcher', () => ({ dispatchHostRpc: jest.fn() }));
jest.mock('../../activity-registry', () => ({
  applyChildActivityDelta: jest.fn(),
  resetChildActivity: jest.fn(),
}));
jest.mock('@/lib/agent-runs/registry', () => ({
  applyChildAgentRun: jest.fn(),
  resetChildAgentRuns: jest.fn(),
}));
// The host makes its logger as it loads; every `child()` is the one logger here.
jest.mock('@/lib/logger', () => {
  const log: Record<string, jest.Mock> = {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), trace: jest.fn(),
  };
  log.child = jest.fn(() => log);
  return { logger: log };
});
type FakeChild = EventEmitter & { killed: boolean; send: jest.Mock; kill: jest.Mock };

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.killed = false;
  child.send = jest.fn();
  child.kill = jest.fn(() => {
    child.killed = true;
    return true;
  });
  return child;
}

/** The child goes away: the process exits, then its IPC channel closes. */
function childGoesAway(child: FakeChild, code: number | null = 0, signal: string | null = null): void {
  child.emit('exit', code, signal);
  child.emit('close', code, signal);
}

/** Has `promise` settled yet? */
async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => { settled = true; }, () => { settled = true; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  return settled;
}

describe('processor host: the shutdown drain', () => {
  const savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  let child: FakeChild;

  beforeEach(() => {
    jest.clearAllMocks();
    globalThis.__quilltapJobHost = undefined;
    globalThis.__quilltapProcessLifecycle = undefined;
    process.env.ENCRYPTION_MASTER_PEPPER = 'test-pepper';
    child = fakeChild();
    mockFork.mockImplementation(() => child);
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.__quilltapJobHost = undefined;
    globalThis.__quilltapProcessLifecycle = undefined;
    if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
    else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  });

  it('registers itself with the process lifecycle when the child is spawned, and installs no signal handler', () => {
    const sigtermBefore = process.listenerCount('SIGTERM');

    ensureProcessorRunning();

    expect([...(globalThis.__quilltapProcessLifecycle?.drains.keys() ?? [])]).toEqual(['background-job child']);
    expect(globalThis.__quilltapProcessLifecycle?.drains.get('background-job child')).toBe(drainJobChildForShutdown);
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);
  });

  it('stops claiming, asks the child to finish, and waits for it to go', async () => {
    ensureProcessorRunning();

    const drained = drainJobChildForShutdown();

    expect(stopDispatcher).toHaveBeenCalled();
    expect(child.send).toHaveBeenCalledWith({ type: 'shutdown' });
    expect(await isSettled(drained)).toBe(false);

    childGoesAway(child);
    await drained;
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("begins a call from the child in an event-loop turn of its own, and waits for it", async () => {
    let answer: () => void = () => {};
    jest.mocked(dispatchHostRpc).mockImplementation(() => new Promise(resolve => {
      answer = () => resolve({ type: 'host-rpc-response', requestId: 'r1', ok: true, value: null } as never);
    }));
    ensureProcessorRunning();
    child.emit('message', { type: 'host-rpc', requestId: 'r1', method: 'countRecentAdmissions', args: {} });
    const drained = drainJobChildForShutdown();
    childGoesAway(child);

    // Neither at once nor in a promise job of this turn, where an open
    // transaction's awaits run.
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect(dispatchHostRpc).not.toHaveBeenCalled();

    expect(await isSettled(drained)).toBe(false);
    expect(dispatchHostRpc).toHaveBeenCalledTimes(1);
    expect(await isSettled(drained)).toBe(false);
    answer();
    await drained;
  });

  it('hands on a write the child sent outside its batch, and waits for it', async () => {
    let finishApplying!: () => void;
    jest.mocked(applyAlwaysWrite).mockImplementationOnce(() => new Promise<void>(resolve => { finishApplying = resolve; }));
    const message = { type: 'always-write', jobId: 'job-1', write: { method: 'llmLogs.create', args: [{}] } };
    ensureProcessorRunning();
    child.emit('message', message);
    expect(applyAlwaysWrite).toHaveBeenCalledWith(message);

    const drained = drainJobChildForShutdown();
    childGoesAway(child);
    expect(await isSettled(drained)).toBe(false);
    finishApplying();
    await drained;
  });

  it('waits for the results the child sent to be applied before resolving', async () => {
    let finishApplying!: () => void;
    jest.mocked(handleChildJobResult).mockImplementation(
      () => new Promise<void>((resolve) => { finishApplying = resolve; }),
    );
    ensureProcessorRunning();

    const drained = drainJobChildForShutdown();
    // The last job finishes during the drain: its result arrives, then the child goes.
    child.emit('message', { type: 'job-result', jobId: 'job-1', ok: true, writes: [] });
    childGoesAway(child);

    expect(handleChildJobResult).toHaveBeenCalledTimes(1);
    expect(await isSettled(drained)).toBe(false);

    finishApplying();
    await drained;
  });

  it('kills a child that does not finish in time, then still waits for what it sent', async () => {
    jest.useFakeTimers();
    let finishApplying!: () => void;
    jest.mocked(handleChildJobResult).mockImplementation(
      () => new Promise<void>((resolve) => { finishApplying = resolve; }),
    );
    ensureProcessorRunning();
    child.emit('message', { type: 'job-result', jobId: 'job-1', ok: true, writes: [] });

    const drained = drainJobChildForShutdown();
    await jest.advanceTimersByTimeAsync(CHILD_DRAIN_TIMEOUT_MS - 1);
    expect(child.kill).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');

    // A killed child that never closes is waited for only briefly.
    await jest.advanceTimersByTimeAsync(1_000);
    finishApplying();
    await drained;
    expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
  });

  it('hands back the jobs the child did not finish, so a restart retries them (#436)', async () => {
    ensureProcessorRunning();

    const drained = drainJobChildForShutdown();
    expect(abandonInFlightJobs).not.toHaveBeenCalled();
    childGoesAway(child);
    await drained;

    expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
    expect(abandonInFlightJobs).toHaveBeenCalledWith(expect.stringMatching(/shut down/i));
  });

  it('hands back a killed child\'s jobs once it has closed, keeping a result it sent first (#436)', async () => {
    jest.useFakeTimers();
    jest.mocked(handleChildJobResult).mockImplementation(async () => undefined);
    ensureProcessorRunning();

    const drained = drainJobChildForShutdown();
    await jest.advanceTimersByTimeAsync(CHILD_DRAIN_TIMEOUT_MS);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(abandonInFlightJobs).not.toHaveBeenCalled();

    child.emit('message', { type: 'job-result', jobId: 'job-1', ok: true, writes: [] });
    childGoesAway(child);
    await drained;

    expect(jest.mocked(handleChildJobResult).mock.invocationCallOrder[0])
      .toBeLessThan(jest.mocked(abandonInFlightJobs).mock.invocationCallOrder[0]);
  });

  it('waits for the post-commit hooks the applied results started', async () => {
    let finishHooks!: () => void;
    jest.mocked(settlePostCommitWork).mockImplementationOnce(
      () => new Promise<void>((resolve) => { finishHooks = resolve; }),
    );
    ensureProcessorRunning();

    const drained = drainJobChildForShutdown();
    childGoesAway(child);

    expect(await isSettled(drained)).toBe(false);
    expect(settlePostCommitWork).toHaveBeenCalled();

    finishHooks();
    await drained;
  });

  it('waits for parent work that other parent work started while it waited', async () => {
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    jest.mocked(handleChildJobResult)
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve; }))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishSecond = resolve; }));
    ensureProcessorRunning();
    child.emit('message', { type: 'job-result', jobId: 'job-1', ok: true, writes: [] });

    const drained = drainJobChildForShutdown();
    childGoesAway(child);
    await isSettled(drained);
    // A second result lands while the first apply is still running.
    child.emit('message', { type: 'job-result', jobId: 'job-2', ok: true, writes: [] });
    finishFirst();
    expect(await isSettled(drained)).toBe(false);

    finishSecond();
    await drained;
  });

  it('resolves at once when there is no child', async () => {
    await expect(drainJobChildForShutdown()).resolves.toBeUndefined();
    expect(stopDispatcher).toHaveBeenCalled();
    expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
  });

  it('logs no error or warning when the child dies of the signal that stopped the server (#997)', async () => {
    ensureProcessorRunning();

    const drained = drainJobChildForShutdown();
    // The signal reached the whole group: the child is gone before it reads
    // `shutdown`, and the failed write surfaces as its 'error' event.
    child.emit('error', new Error('write EPIPE'));
    childGoesAway(child, null, 'SIGTERM');
    await drained;

    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(expect.any(String), { error: 'write EPIPE' });
    expect(logger.debug).toHaveBeenCalledWith(expect.any(String), { code: null, signal: 'SIGTERM' });
  });

  it('does not respawn the child once the drain has begun', async () => {
    ensureProcessorRunning();
    const drained = drainJobChildForShutdown();
    childGoesAway(child);
    await drained;

    ensureProcessorRunning();

    expect(mockFork).toHaveBeenCalledTimes(1);
  });
});
