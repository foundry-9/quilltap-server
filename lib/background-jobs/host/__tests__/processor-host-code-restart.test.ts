/**
 * A development restart of the job child for a code change
 * (`restartJobChildForCodeChange`, called by `server/dev.mts`) costs no job
 * anything. It stops claiming, waits with no time limit for the jobs the child
 * is running to finish, and only then stops the idle child and forks a new
 * one. Whatever is still in flight when the child goes is returned to the
 * queue as it was (`returnInFlightJobsToQueue`), never failed through
 * `abandonInFlightJobs`, which spends an attempt and can mark a job DEAD.
 *
 * A stop, a lock or shutdown that begins while it waits takes over; changes
 * that arrive during a restart are gathered into one more restart.
 */

import { EventEmitter } from 'events';
import {
  CODE_RESTART_IDLE_POLL_MS,
  ensureProcessorRunning,
  restartJobChildForCodeChange,
  stopProcessor,
} from '../processor-host';
import {
  abandonInFlightJobs,
  getInFlightJobIds,
  returnInFlightJobsToQueue,
  startDispatcher,
  stopDispatcher,
} from '../job-dispatcher';

const mockFork = jest.fn();
jest.mock('child_process', () => ({
  fork: (...args: unknown[]) => mockFork(...args),
}));
jest.mock('../job-dispatcher', () => ({
  startDispatcher: jest.fn(),
  stopDispatcher: jest.fn(),
  dispatcherWake: jest.fn(),
  getDispatcherSnapshot: jest.fn(() => ({ inFlight: 0 })),
  handleChildJobResult: jest.fn(async () => undefined),
  abandonInFlightJobs: jest.fn(async () => 0),
  returnInFlightJobsToQueue: jest.fn(async () => 0),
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

type FakeChild = EventEmitter & { killed: boolean; send: jest.Mock; kill: jest.Mock };

/** A child that exits and closes as soon as it is asked to shut down. */
function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.killed = false;
  child.send = jest.fn((msg: { type: string }) => {
    if (msg.type === 'shutdown') {
      setImmediate(() => {
        child.emit('exit', 0, null);
        child.emit('close', 0, null);
      });
    }
    return true;
  });
  child.kill = jest.fn(() => {
    child.killed = true;
    return true;
  });
  return child;
}

/** Let the restart's awaits and the fake child's `setImmediate` run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('processor host: restarting the job child for a code change', () => {
  const savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  let children: FakeChild[];
  let inFlight: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    globalThis.__quilltapJobHost = undefined;
    globalThis.__quilltapProcessLifecycle = undefined;
    process.env.ENCRYPTION_MASTER_PEPPER = 'test-pepper';
    children = [];
    inFlight = [];
    mockFork.mockImplementation(() => {
      const child = fakeChild();
      children.push(child);
      return child;
    });
    jest.mocked(getInFlightJobIds).mockImplementation(() => [...inFlight]);
  });

  afterEach(() => {
    globalThis.__quilltapJobHost = undefined;
    globalThis.__quilltapProcessLifecycle = undefined;
    if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
    else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  });

  it('restarts an idle child at once and starts claiming again', async () => {
    ensureProcessorRunning();
    expect(children).toHaveLength(1);

    await restartJobChildForCodeChange('lib/example.ts');

    expect(children[0].send).toHaveBeenCalledWith({ type: 'shutdown' });
    expect(children).toHaveLength(2);
    expect(startDispatcher).toHaveBeenCalledTimes(2);
    expect(abandonInFlightJobs).not.toHaveBeenCalled();
    expect(returnInFlightJobsToQueue).toHaveBeenCalledTimes(1);
  });

  it('waits, with no time limit, for the jobs in flight to finish; it never fails one', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      ensureProcessorRunning();
      inFlight = ['job-1'];

      const restart = restartJobChildForCodeChange('lib/example.ts');
      await jest.advanceTimersByTimeAsync(60_000);

      // Still waiting: no new job claimed, the old child asked for nothing.
      expect(stopDispatcher).toHaveBeenCalled();
      expect(children[0].send).not.toHaveBeenCalledWith({ type: 'shutdown' });
      expect(children).toHaveLength(1);

      // The job finishes; the next look finds the child idle.
      inFlight = [];
      await jest.advanceTimersByTimeAsync(CODE_RESTART_IDLE_POLL_MS);
      jest.useRealTimers();
      await restart;

      expect(children[0].send).toHaveBeenCalledWith({ type: 'shutdown' });
      expect(children).toHaveLength(2);
      expect(abandonInFlightJobs).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('hands back what the child did not finish through the return to the queue, never the failure path', async () => {
    ensureProcessorRunning();

    await restartJobChildForCodeChange('lib/example.ts');

    expect(returnInFlightJobsToQueue).toHaveBeenCalledWith(expect.stringContaining('code change'));
    expect(abandonInFlightJobs).not.toHaveBeenCalled();
  });

  it('gives way to a stop that begins while it waits', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      ensureProcessorRunning();
      inFlight = ['job-1'];
      const restart = restartJobChildForCodeChange('lib/example.ts');
      await jest.advanceTimersByTimeAsync(CODE_RESTART_IDLE_POLL_MS);

      const stop = stopProcessor();
      inFlight = [];
      await stop;
      await jest.advanceTimersByTimeAsync(CODE_RESTART_IDLE_POLL_MS);
      await restart;

      // The stop's own hand-back ran; the restart forked nothing.
      expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
      expect(returnInFlightJobsToQueue).not.toHaveBeenCalled();
      expect(children).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('gathers changes made during a restart into one more restart', async () => {
    ensureProcessorRunning();

    const first = restartJobChildForCodeChange('lib/a.ts');
    const second = restartJobChildForCodeChange('lib/b.ts');
    const third = restartJobChildForCodeChange('lib/c.ts');
    await Promise.all([first, second, third]);
    await settle();

    expect(children).toHaveLength(3);
    expect(abandonInFlightJobs).not.toHaveBeenCalled();
  });

  it('does nothing when no child is running', async () => {
    await restartJobChildForCodeChange('lib/example.ts');
    expect(mockFork).not.toHaveBeenCalled();
    expect(stopDispatcher).not.toHaveBeenCalled();
  });
});
