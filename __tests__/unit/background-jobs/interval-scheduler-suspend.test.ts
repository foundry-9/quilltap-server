/**
 * Locking the instance holds every interval scheduler: stopped, with runs in
 * progress waited for, and started again at the unlock (#437). A file of its
 * own: the scheduler registry is process-wide, and a run another file's test
 * leaves hanging would hold the suspend's wait forever.
 */

import {
  createIntervalScheduler,
  resumeIntervalSchedulers,
  suspendIntervalSchedulers,
} from '@/lib/background-jobs/interval-scheduler';

let keySeq = 0;
const freshKey = () => `test.intervalSchedulerSuspend.${++keySeq}`;

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('suspendIntervalSchedulers / resumeIntervalSchedulers (#437)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    globalThis.__quilltapProcessLifecycle = undefined;
  });

  afterEach(() => {
    resumeIntervalSchedulers('lock');
    jest.useRealTimers();
    globalThis.__quilltapProcessLifecycle = undefined;
  });

  it('stops a running scheduler, waits for its run in progress, and starts it again on resume', async () => {
    let finishRun!: () => void;
    const run = jest.fn(() => new Promise<void>((resolve) => { finishRun = resolve; }));
    const scheduler = createIntervalScheduler({ key: freshKey(), run });
    scheduler.start(1000);
    jest.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(1);

    let suspended = false;
    const suspending = suspendIntervalSchedulers('lock').then(() => { suspended = true; });
    await flush();
    expect(scheduler.isRunning()).toBe(false);
    expect(suspended).toBe(false);

    finishRun();
    await suspending;
    expect(suspended).toBe(true);

    jest.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(1);

    resumeIntervalSchedulers('lock');
    expect(scheduler.isRunning()).toBe(true);
    jest.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(2);

    finishRun();
    scheduler.stop();
    await scheduler.settle();
  });

  it('does not repeat a start-up run that had already fired', async () => {
    const run = jest.fn(async () => undefined);
    const startupRun = jest.fn(async () => undefined);
    const scheduler = createIntervalScheduler({ key: freshKey(), run, startup: { run: startupRun } });
    scheduler.start(1000);
    expect(startupRun).toHaveBeenCalledTimes(1);

    await suspendIntervalSchedulers('lock');
    resumeIntervalSchedulers('lock');

    expect(startupRun).toHaveBeenCalledTimes(1);
    expect(scheduler.isRunning()).toBe(true);
    scheduler.stop();
  });

  it('holds a start that arrives while suspended until the resume', async () => {
    const run = jest.fn(async () => undefined);
    await suspendIntervalSchedulers('lock');
    const scheduler = createIntervalScheduler({ key: freshKey(), run, startup: {} });
    scheduler.start(1000);

    expect(scheduler.isRunning()).toBe(false);
    expect(run).not.toHaveBeenCalled();

    resumeIntervalSchedulers('lock');
    expect(scheduler.isRunning()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });

  it('leaves a scheduler stopped on purpose stopped', async () => {
    const run = jest.fn(async () => undefined);
    const scheduler = createIntervalScheduler({ key: freshKey(), run });
    await suspendIntervalSchedulers('lock');
    scheduler.start(1000);
    scheduler.stop();

    resumeIntervalSchedulers('lock');
    expect(scheduler.isRunning()).toBe(false);
  });

  it('stays held until the last holder lets go', async () => {
    const run = jest.fn(async () => undefined);
    const scheduler = createIntervalScheduler({ key: freshKey(), run });
    scheduler.start(1000);
    await suspendIntervalSchedulers('lock');
    await suspendIntervalSchedulers('restore:one');

    resumeIntervalSchedulers('restore:one');
    jest.advanceTimersByTime(5000);
    expect(scheduler.isRunning()).toBe(false);
    expect(run).not.toHaveBeenCalled();

    resumeIntervalSchedulers('lock');
    expect(scheduler.isRunning()).toBe(true);
    scheduler.stop();
  });
});
