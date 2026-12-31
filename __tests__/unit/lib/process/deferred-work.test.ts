/**
 * Work that outlives its caller (`lib/process/deferred-work.ts`): a shutdown
 * runs it at once and waits for it, and a lock finishes it and keeps what is
 * asked for later until the unlock.
 */

import {
  _endDeferredWorkForTesting, _reopenDeferredWorkForTesting,
  cancelDeferredWork, deferWork, resumeDeferredWork, suspendDeferredWork, trackWork,
} from '@/lib/process/deferred-work';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { registerDatabaseTeardown, shutDownGracefully } from '@/lib/process-lifecycle';
import { createKeyedCoalescer } from '@/lib/utils/coalesce-by-key';
import { useFakeRepositories } from '../../../helpers/fake-repositories';
import { defineFence } from '../../../helpers/fence';

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
};
const turn = () => new Promise<void>((resolve) => { setImmediate(resolve); });

let order: string[];
const step = (name: string) => jest.fn(async () => { order.push(name); });

beforeEach(() => {
  order = [];
  globalThis.__quilltapProcessLifecycle = undefined;
  _reopenDeferredWorkForTesting();
});

afterEach(async () => {
  jest.useRealTimers();
  await _endDeferredWorkForTesting();
  _reopenDeferredWorkForTesting();
  globalThis.__quilltapProcessLifecycle = undefined;
});

describe('deferWork', () => {
  beforeEach(() => { jest.useFakeTimers(); });

  it('runs once, after the last request for its key', async () => {
    const run = step('run');
    deferWork('store', 2_000, run);
    await jest.advanceTimersByTimeAsync(1_500);
    deferWork('store', 2_000, run);
    await jest.advanceTimersByTimeAsync(1_500);
    expect(run).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not run once it is cancelled, and other keys go on', async () => {
    deferWork('one', 10, step('one'));
    deferWork('two', 10, step('two'));
    cancelDeferredWork('one');
    await jest.advanceTimersByTimeAsync(10);
    expect(order).toEqual(['two']);
  });

  it('contains a run that fails', async () => {
    deferWork('store', 10, async () => { throw new Error('deliberate'); });
    await jest.advanceTimersByTimeAsync(10);
    await expect(suspendDeferredWork()).resolves.toBeUndefined();
  });
});

describe('at a shutdown', () => {
  let exit: jest.SpyInstance;
  beforeEach(() => {
    exit = jest.spyOn(process, 'exit').mockImplementation((() => { order.push('exit'); }) as never);
    registerDatabaseTeardown(() => { order.push('closed'); });
  });
  afterEach(() => { exit.mockRestore(); });

  it('runs what waits at once, drops what can wait, and waits for what those runs start', async () => {
    deferWork('embed', 60_000, async () => { deferWork('after', 60_000, step('after')); order.push('embed'); });
    deferWork('prune', 60_000, step('prune'), { canWait: true });
    await shutDownGracefully('SIGTERM');
    expect(order).toEqual(['after', 'embed', 'closed', 'exit']);
  });

  it('waits for a coalesced pass nobody awaits, and for the one queued behind it', async () => {
    const coalesce = createKeyedCoalescer('test.deferred-work');
    const { open, opened } = gate();
    void coalesce('store', async () => { await opened; order.push('first'); });
    void coalesce('store', step('second'));
    const done = shutDownGracefully('SIGTERM');
    await turn();
    expect(order).toEqual([]);
    open();
    await done;
    expect(order).toEqual(['first', 'second', 'closed', 'exit']);
  });

  it('starts nothing when the instance is locked, whose databases are closed', async () => {
    void trackWork(Promise.resolve());
    await suspendDeferredWork();
    deferWork('late', 0, step('late'));
    await shutDownGracefully('SIGTERM');
    expect(order).toEqual(['closed', 'exit']);
  });
});

describe('at a lock', () => {
  it('finishes what waits and what runs, and keeps the rest for the unlock', async () => {
    const { open, opened } = gate();
    void trackWork(opened);
    deferWork('embed', 60_000, step('embed'));
    deferWork('prune', 60_000, step('prune'), { canWait: true });
    let held = false;
    const suspending = suspendDeferredWork().then(() => { held = true; });
    await turn();
    expect(order).toEqual(['embed']);
    expect(held).toBe(false);
    open();
    await suspending;

    deferWork('late', 0, step('late'));
    await turn();
    expect(order).toEqual(['embed']);
    resumeDeferredWork();
    expect(order).toEqual(['embed', 'prune', 'late']);
  });

  it('does not wait for ever for a run that hangs', async () => {
    const { open, opened } = gate();
    void trackWork(opened);
    await suspendDeferredWork(5);
    deferWork('late', 0, step('late'));
    expect(order).toEqual([]);
    open();
  });

  it('keeps an embedding pass that is asked for directly', async () => {
    const findEmbeddingFlagsWithUnread = jest.fn(async () => ({ links: [], unread: [] }));
    useFakeRepositories({
      docMountFileLinks: { findEmbeddingFlagsWithUnread },
      docMountChunks: { findUnembeddedByMountPointId: async () => [] },
    });
    await suspendDeferredWork();
    await expect(enqueueEmbeddingJobsForMountPoint('store')).resolves.toBe(0);
    expect(findEmbeddingFlagsWithUnread).not.toHaveBeenCalled();
    resumeDeferredWork();
    await turn();
    expect(findEmbeddingFlagsWithUnread).toHaveBeenCalledWith('store');
  });
});

defineFence({
  name: 'deferred follow-ups of the stores and the embeddings',
  door: 'deferWork (lib/process/deferred-work.ts): a shutdown and a lock can neither run nor wait for a bare timer',
  roots: ['lib/mount-index', 'lib/embedding', 'lib/documents', 'lib/photos'],
  sees: ['lib/mount-index/watcher.ts', 'lib/embedding/prune-embedding-status.ts'],
  find: /\bsetTimeout\s*\(/g,
  allowed: {
    'lib/mount-index/watcher.ts': { reason: 'The debounced realtime hint, which reads and writes no database.', matches: 1 },
    'lib/embedding/embedding-service.ts': { reason: 'A short sleep that its caller awaits, not work left behind.', matches: 1 },
  },
  catches: ['state.timer = setTimeout(() => followUp(id), 2000)'],
  passes: ["deferWork('store', 2000, () => followUp(id))"],
});
