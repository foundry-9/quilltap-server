/**
 * The one shape the parent's periodic schedulers share: a process-wide timer
 * (a second copy of a scheduler module finds the first copy's timer running),
 * an optional start-up run, no overlapping runs, unref'd timers, and a
 * shutdown drain that stops it and waits for a run in progress.
 */

import { createIntervalScheduler } from '@/lib/background-jobs/interval-scheduler';
import { operationsOpenSince } from '@/lib/process/open-operations';

let keySeq = 0;
/** A fresh process-wide key per test: the registry outlives each test. */
const freshKey = () => `test.intervalScheduler.${++keySeq}`;

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('createIntervalScheduler', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    globalThis.__quilltapProcessLifecycle = undefined;
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.__quilltapProcessLifecycle = undefined;
  });

  it('runs on the interval, and not before the first one without a start-up run', async () => {
    const run = jest.fn(async () => undefined);
    const scheduler = createIntervalScheduler({ key: freshKey(), run });

    scheduler.start(1_000);
    expect(scheduler.isRunning()).toBe(true);
    expect(run).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(2);

    scheduler.stop();
    expect(scheduler.isRunning()).toBe(false);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('is open under the scheduler\'s name while it runs, and not after a run that fails', async () => {
    const key = freshKey();
    let inside: string[] = [];
    const scheduler = createIntervalScheduler({ key, run: async () => {
      inside = operationsOpenSince(performance.now());
      throw new Error('deliberate');
    } });
    scheduler.start(1_000);
    await jest.advanceTimersByTimeAsync(1_000);
    await scheduler.settle();
    scheduler.stop();
    expect(inside).toEqual([`scheduled run: ${key}`]);
    expect(operationsOpenSince(performance.now())).toEqual([]);
  });

  it('runs at once on start when asked, through the start-up variant when given', async () => {
    const run = jest.fn(async () => undefined);
    const startupRun = jest.fn(async () => undefined);
    const immediate = createIntervalScheduler({ key: freshKey(), run, startup: {} });
    const variant = createIntervalScheduler({ key: freshKey(), run, startup: { run: startupRun } });

    immediate.start(60_000);
    variant.start(60_000);

    expect(run).toHaveBeenCalledTimes(1);
    expect(startupRun).toHaveBeenCalledTimes(1);
    immediate.stop();
    variant.stop();
  });

  it('delays the start-up run, and stop cancels it before it fires', async () => {
    const run = jest.fn(async () => undefined);
    const scheduler = createIntervalScheduler({ key: freshKey(), run, startup: { delayMs: 500 } });

    scheduler.start(60_000);
    await jest.advanceTimersByTimeAsync(499);
    expect(run).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);

    const cancelled = createIntervalScheduler({ key: freshKey(), run, startup: { delayMs: 500 } });
    cancelled.start(60_000);
    cancelled.stop();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });

  it('is one timer per process: a second copy bound to the same key does not start another', async () => {
    const key = freshKey();
    const first = jest.fn(async () => undefined);
    const second = jest.fn(async () => undefined);
    const copyA = createIntervalScheduler({ key, run: first });
    const copyB = createIntervalScheduler({ key, run: second });

    copyA.start(1_000);
    copyB.start(1_000);
    expect(copyB.isRunning()).toBe(true);

    await jest.advanceTimersByTimeAsync(1_000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();

    copyB.stop();
    expect(copyA.isRunning()).toBe(false);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('never overlaps a run still in progress', async () => {
    let finish!: () => void;
    const run = jest.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const scheduler = createIntervalScheduler({ key: freshKey(), run });

    scheduler.start(1_000);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(run).toHaveBeenCalledTimes(1);

    finish();
    await flush();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it('logs a failed run and keeps the schedule', async () => {
    const run = jest.fn(async () => { throw new Error('boom'); });
    const scheduler = createIntervalScheduler({ key: freshKey(), run });

    scheduler.start(1_000);
    await jest.advanceTimersByTimeAsync(2_000);

    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.isRunning()).toBe(true);
    scheduler.stop();
  });

  it('unrefs its timers', () => {
    const unref = jest.fn();
    const realSetInterval = global.setInterval;
    const spy = jest.spyOn(global, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
      const handle = realSetInterval(fn, ms);
      const original = handle.unref.bind(handle);
      handle.unref = () => { unref(); return original(); };
      return handle;
    }) as typeof setInterval);
    try {
      const scheduler = createIntervalScheduler({ key: freshKey(), run: async () => undefined });
      scheduler.start(1_000);
      expect(unref).toHaveBeenCalled();
      scheduler.stop();
    } finally {
      spy.mockRestore();
    }
  });

  it('registers a shutdown drain that stops it and waits for the run in progress', async () => {
    let finish!: () => void;
    const run = jest.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const key = freshKey();
    const scheduler = createIntervalScheduler({ key, run, startup: {} });
    scheduler.start(1_000);

    const drain = globalThis.__quilltapProcessLifecycle?.drains.get(`scheduler ${key}`);
    expect(drain).toBeDefined();

    let drained = false;
    const draining = drain!().then(() => { drained = true; });
    await flush();
    expect(scheduler.isRunning()).toBe(false);
    expect(drained).toBe(false);

    finish();
    await draining;
    expect(drained).toBe(true);
  });
});
