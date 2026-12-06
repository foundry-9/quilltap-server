/**
 * @jest-environment node
 *
 * One indexer at a time per file (#400). Two passes over the same file used
 * to interleave their awaits; the lock runs them one after the other, and
 * leaves other files alone.
 */

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});

import { withIndexPathLock } from '@/lib/mount-index/index-path-lock';

/** A pass that records when it starts and ends, and yields in between. */
function pass(log: string[], name: string, turns = 3) {
  return async () => {
    log.push(`${name}:start`);
    for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve));
    log.push(`${name}:end`);
    return name;
  };
}

describe('withIndexPathLock', () => {
  it('runs passes over one file one after the other, in the order they asked', async () => {
    const log: string[] = [];

    const results = await Promise.all([
      withIndexPathLock('mp-1', 'notes/a.md', pass(log, 'first')),
      withIndexPathLock('mp-1', 'notes/a.md', pass(log, 'second')),
    ]);

    expect(results).toEqual(['first', 'second']);
    expect(log).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });

  it('treats a re-cased path, or one with the other separator, as the same file', async () => {
    const log: string[] = [];

    await Promise.all([
      withIndexPathLock('mp-1', 'Notes/A.md', pass(log, 'first')),
      withIndexPathLock('mp-1', 'notes\\a.md', pass(log, 'second')),
    ]);

    expect(log).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });

  it('lets passes over other files, or the same path in another store, run alongside', async () => {
    const log: string[] = [];

    await Promise.all([
      withIndexPathLock('mp-1', 'a.md', pass(log, 'a')),
      withIndexPathLock('mp-1', 'b.md', pass(log, 'b')),
      withIndexPathLock('mp-2', 'a.md', pass(log, 'other-store')),
    ]);

    expect(log.slice(0, 3)).toEqual(['a:start', 'b:start', 'other-store:start']);
  });

  it('goes on to the next pass when one throws', async () => {
    const log: string[] = [];

    const failing = withIndexPathLock('mp-1', 'c.md', async () => {
      log.push('failing');
      throw new Error('disk on fire');
    });
    const next = withIndexPathLock('mp-1', 'c.md', pass(log, 'next', 1));

    await expect(failing).rejects.toThrow('disk on fire');
    await expect(next).resolves.toBe('next');
    expect(log).toEqual(['failing', 'next:start', 'next:end']);
  });
});
