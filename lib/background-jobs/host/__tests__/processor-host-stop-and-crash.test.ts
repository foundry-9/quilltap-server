/**
 * How the host treats a child that goes away while the server keeps running.
 *
 * A crash: the jobs the dead child was running are handed back to the
 * dispatcher's `abandonInFlightJobs` once its IPC channel has closed (so a
 * result it sent first is applied, not abandoned), the claim loop stops until
 * the respawn starts it again, and the respawn counts toward the crash budget.
 * Before, nothing told the dispatcher, whose in-flight map kept the dead
 * jobs — holding claim slots and hiding the rows from the stuck sweep — and
 * the respawn's `startDispatcher` was a no-op.
 *
 * A deliberate stop (Stop Queue): it used to kill the child at once and reset
 * its flag synchronously, so the exit that arrived later looked like a crash —
 * respawned five seconds on and spent the crash budget, until five presses
 * left `childCrashed` set. It now drains the child the way shutdown does,
 * abandons what did not finish, and stays stopped until started again.
 *
 * A suspension (locking the instance): the child has its own handles on the
 * databases and its own copy of the key, and locking used to leave it running.
 * `suspendProcessor` stops it, waits for this process to finish applying its
 * results, and holds it stopped until `resumeProcessor` — a plain stop would
 * be undone by the next enqueue or poll, which could land before the key had
 * left memory.
 */

import { EventEmitter } from 'events';
import { logger } from '@/lib/logger';
import {
  CHILD_DRAIN_TIMEOUT_MS,
  ensureProcessorRunning,
  getProcessorStatus,
  resumeProcessor,
  stopProcessor,
  suspendProcessor,
} from '../processor-host';
import {
  abandonInFlightJobs,
  getInFlightJobIds,
  settlePostCommitWork,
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
  getDispatcherSnapshot: jest.fn(() => ({ inFlight: 2 })),
  handleChildJobResult: jest.fn(async () => undefined),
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
function childGoesAway(child: FakeChild, code: number | null, signal: string | null = null): void {
  child.emit('exit', code, signal);
  child.emit('close', code, signal);
}

const RESTART_BACKOFF_MS = 5_000;
/** How long a stop waits for a child it had to kill to close. */
const CHILD_KILL_GRACE_MS = 1_000;

describe('processor host: a child that goes away', () => {
  const savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  let children: FakeChild[];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    globalThis.__quilltapJobHost = undefined;
    globalThis.__quilltapProcessLifecycle = undefined;
    process.env.ENCRYPTION_MASTER_PEPPER = 'test-pepper';
    children = [];
    mockFork.mockImplementation(() => {
      const child = fakeChild();
      children.push(child);
      return child;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.__quilltapJobHost = undefined;
    globalThis.__quilltapProcessLifecycle = undefined;
    if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
    else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  });

  describe('a crash', () => {
    it('is logged: an error at error, the exit at warn', () => {
      ensureProcessorRunning();

      children[0].emit('error', new Error('write EPIPE'));
      expect(logger.error).toHaveBeenCalledWith('Child process error', { error: 'write EPIPE' });

      childGoesAway(children[0], 1);
      expect(logger.warn).toHaveBeenCalledWith('Child process exited', { code: 1, signal: null });
    });

    it('stops claiming and abandons the jobs the dead child was running once its channel closes', () => {
      ensureProcessorRunning();
      jest.mocked(getInFlightJobIds).mockReturnValueOnce(['a', 'b']);

      children[0].emit('exit', 1, null);
      expect(stopDispatcher).toHaveBeenCalled();
      expect(abandonInFlightJobs).not.toHaveBeenCalled();

      children[0].emit('close', 1, null);
      expect(abandonInFlightJobs).toHaveBeenCalledWith(expect.stringContaining('code 1'), ['a', 'b']);
    });

    it('abandons on a signal death too', () => {
      ensureProcessorRunning();
      childGoesAway(children[0], null, 'SIGKILL');

      expect(abandonInFlightJobs).toHaveBeenCalledWith(expect.stringContaining('SIGKILL'), []);
    });

    it('respawns after the backoff and starts the dispatcher again', () => {
      ensureProcessorRunning();
      expect(startDispatcher).toHaveBeenCalledTimes(1);

      childGoesAway(children[0], 1);
      jest.advanceTimersByTime(RESTART_BACKOFF_MS);

      expect(mockFork).toHaveBeenCalledTimes(2);
      expect(startDispatcher).toHaveBeenCalledTimes(2);
      expect(getProcessorStatus()).toMatchObject({ running: true, childCrashed: false });
    });

    it('gives up after five crashes in a minute', () => {
      ensureProcessorRunning();
      for (let i = 0; i < 5; i++) {
        childGoesAway(children[i], 1);
        jest.advanceTimersByTime(RESTART_BACKOFF_MS);
      }

      expect(getProcessorStatus().childCrashed).toBe(true);
      expect(abandonInFlightJobs).toHaveBeenCalledTimes(5);
    });
  });

  describe('a deliberate stop', () => {
    it('drains the child: asks it to finish, waits for it, then abandons what is left', async () => {
      ensureProcessorRunning();
      const child = children[0];

      const stopped = stopProcessor();
      expect(stopDispatcher).toHaveBeenCalled();
      expect(child.send).toHaveBeenCalledWith({ type: 'shutdown' });
      expect(child.kill).not.toHaveBeenCalled();
      expect(abandonInFlightJobs).not.toHaveBeenCalled();

      childGoesAway(child, 0);
      await stopped;

      expect(child.kill).not.toHaveBeenCalled();
      expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
      expect(getProcessorStatus().running).toBe(false);
    });

    it('kills a child that does not finish in time, then abandons', async () => {
      ensureProcessorRunning();
      const child = children[0];
      child.kill.mockImplementation(() => {
        child.killed = true;
        childGoesAway(child, null, 'SIGKILL');
        return true;
      });

      const stopped = stopProcessor();
      await jest.advanceTimersByTimeAsync(CHILD_DRAIN_TIMEOUT_MS);
      await stopped;

      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
    });

    it('is not a crash: no respawn, and no crash budget spent, however often it is pressed', async () => {
      for (let i = 0; i < 6; i++) {
        ensureProcessorRunning();
        const child = children[i];
        // The child dies of a signal rather than exiting cleanly.
        const stopped = stopProcessor();
        childGoesAway(child, null, 'SIGTERM');
        await stopped;
        await jest.advanceTimersByTimeAsync(RESTART_BACKOFF_MS);
        expect(mockFork).toHaveBeenCalledTimes(i + 1);
      }

      expect(getProcessorStatus().childCrashed).toBe(false);
    });

    it('stays stopped until started again', async () => {
      ensureProcessorRunning();
      const stopped = stopProcessor();
      childGoesAway(children[0], 0);
      await stopped;
      await jest.advanceTimersByTimeAsync(RESTART_BACKOFF_MS * 2);
      expect(mockFork).toHaveBeenCalledTimes(1);

      ensureProcessorRunning();

      expect(mockFork).toHaveBeenCalledTimes(2);
      expect(getProcessorStatus().running).toBe(true);
    });

    it('a start asked for while the stop drains happens once the drain is over', async () => {
      ensureProcessorRunning();
      const stopped = stopProcessor();

      ensureProcessorRunning();
      expect(mockFork).toHaveBeenCalledTimes(1);

      childGoesAway(children[0], 0);
      await stopped;
      await Promise.resolve();

      expect(mockFork).toHaveBeenCalledTimes(2);
    });

    it('a crash timer left over from before the stop does not respawn the child', async () => {
      ensureProcessorRunning();
      childGoesAway(children[0], 1);

      await stopProcessor();
      await jest.advanceTimersByTimeAsync(RESTART_BACKOFF_MS);

      expect(mockFork).toHaveBeenCalledTimes(1);
    });

    it('resolves at once with no child', async () => {
      await expect(stopProcessor()).resolves.toBeUndefined();
      expect(stopDispatcher).toHaveBeenCalled();
    });

    it('waits a moment for a killed child to close, so "stopped" means the child has gone', async () => {
      ensureProcessorRunning();
      const child = children[0];

      const stopped = stopProcessor();
      await jest.advanceTimersByTimeAsync(CHILD_DRAIN_TIMEOUT_MS);
      // SIGKILL at once: the child ignores SIGTERM.
      expect(child.kill.mock.calls).toEqual([['SIGKILL']]);
      expect(abandonInFlightJobs).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(CHILD_KILL_GRACE_MS - 1);
      expect(abandonInFlightJobs).not.toHaveBeenCalled();
      childGoesAway(child, null, 'SIGKILL');
      await stopped;

      expect(child.kill).toHaveBeenCalledTimes(1);
      expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalled();
      expect(getProcessorStatus().running).toBe(false);
    });

    it('reports a killed child that never closes, and hands its jobs back anyway', async () => {
      ensureProcessorRunning();

      const stopped = stopProcessor();
      await jest.advanceTimersByTimeAsync(CHILD_DRAIN_TIMEOUT_MS + CHILD_KILL_GRACE_MS);
      await stopped;

      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('still running'), expect.anything());
      expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
    });

    it('logs no error or warning for the exit it asked for, even when a failed write surfaces after it (#997)', async () => {
      ensureProcessorRunning();
      const child = children[0];

      const stopped = stopProcessor();
      child.emit('exit', 0, null);
      child.emit('error', new Error('write EPIPE'));
      child.emit('close', 0, null);
      await stopped;

      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('a suspension for a lock', () => {
    it('stops the child and waits for this process to finish with its results', async () => {
      ensureProcessorRunning();
      const child = children[0];

      const suspended = suspendProcessor();
      expect(stopDispatcher).toHaveBeenCalled();
      expect(child.send).toHaveBeenCalledWith({ type: 'shutdown' });
      expect(settlePostCommitWork).not.toHaveBeenCalled();

      childGoesAway(child, 0);
      await suspended;

      expect(abandonInFlightJobs).toHaveBeenCalledTimes(1);
      // The applies and their post-commit hooks need the databases, which the
      // caller closes next.
      expect(settlePostCommitWork).toHaveBeenCalledTimes(1);
      expect(getProcessorStatus().running).toBe(false);
    });

    it('holds: nothing that wakes the processor forks a child until it is resumed', async () => {
      ensureProcessorRunning();
      const suspended = suspendProcessor();
      childGoesAway(children[0], 0);
      await suspended;

      // An enqueue, a poll of the Tasks Queue, a crash timer: all come here.
      ensureProcessorRunning();
      ensureProcessorRunning();
      await jest.advanceTimersByTimeAsync(RESTART_BACKOFF_MS * 2);

      expect(mockFork).toHaveBeenCalledTimes(1);
      expect(getProcessorStatus().running).toBe(false);
    });

    it('a start asked for while it drains does not happen once the drain is over', async () => {
      // A plain stop honours such a start. Here the key is about to leave
      // memory, and the child it forked would have kept a copy.
      ensureProcessorRunning();
      const suspended = suspendProcessor();

      ensureProcessorRunning();
      childGoesAway(children[0], 0);
      await suspended;
      await Promise.resolve();

      expect(mockFork).toHaveBeenCalledTimes(1);
    });

    it('holds with no child running, too', async () => {
      await suspendProcessor();

      ensureProcessorRunning();

      expect(mockFork).not.toHaveBeenCalled();
    });

    it('starts again when resumed', async () => {
      ensureProcessorRunning();
      const suspended = suspendProcessor();
      childGoesAway(children[0], 0);
      await suspended;

      resumeProcessor();

      expect(mockFork).toHaveBeenCalledTimes(2);
      expect(startDispatcher).toHaveBeenCalledTimes(2);
      expect(getProcessorStatus().running).toBe(true);
    });

    it('a resume with nothing suspended starts nothing', () => {
      // A start that began locked: start-up itself starts the processor, at
      // its own point in the sequence.
      resumeProcessor();

      expect(mockFork).not.toHaveBeenCalled();
    });
  });
});
