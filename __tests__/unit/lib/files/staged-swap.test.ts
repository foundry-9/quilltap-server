/**
 * Shared staged-swap helper (`lib/files/staged-swap.ts`, S15.P9): stage into
 * `.staging/<dirName>-<random>`, swap over the working copy via `.previous/<dirName>`,
 * commit, roll back, and recover interrupted swaps.
 */

import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/lib/database/backends/sqlite/instance-lock-core', () => {
  const actual = jest.requireActual('@/lib/database/backends/sqlite/instance-lock-core');
  return {
    ...actual,
    pidLooksLikeNode: jest.fn((...args: unknown[]) => actual.pidLooksLikeNode(...args)),
  };
});

jest.mock('@/lib/utils/sleep', () => {
  const actual = jest.requireActual('@/lib/utils/sleep');
  return {
    ...actual,
    sleep: jest.fn(async () => undefined),
  };
});

import * as stagedSwapModule from '@/lib/files/staged-swap';
import { createStagedSwap } from '@/lib/files/staged-swap';
import { pidLooksLikeNode } from '@/lib/database/backends/sqlite/instance-lock-core';
import { sleep } from '@/lib/utils/sleep';

let tempRoot: string;
let root: string;

function writeMarker(dir: string, content: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marker.txt'), content, 'utf-8');
}

function readMarker(dir: string): string | null {
  const file = path.join(dir, 'marker.txt');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null;
}

beforeEach(() => {
  jest.clearAllMocks();
  tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-staged-swap-')));
  root = path.join(tempRoot, 'root');
  fs.mkdirSync(root, { recursive: true });
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('createStagedSwap (S15.P9)', () => {
  it('stage creates a new empty folder under .staging beginning with <dirName>-', async () => {
    const swapper = createStagedSwap('test', () => root);
    const staged = await swapper.stage('a');

    expect(path.dirname(staged)).toBe(path.join(root, '.staging'));
    expect(path.basename(staged)).toMatch(/^a-[0-9a-f]{12}$/);
    expect(fs.existsSync(staged)).toBe(true);
    expect(fs.readdirSync(staged)).toEqual([]);
  });

  it('swapIn with no earlier copy then commit leaves staged files in place and no .previous entry', async () => {
    const swapper = createStagedSwap('test', () => root);
    const staged = await swapper.stage('a');
    writeMarker(staged, 'v1');

    const swap = await swapper.swapIn('a', staged);
    await swap.commit();

    expect(readMarker(path.join(root, 'a'))).toBe('v1');
    expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
  });

  it('swapIn over an earlier copy then commit replaces it and deletes the previous copy', async () => {
    writeMarker(path.join(root, 'a'), 'v1');
    const swapper = createStagedSwap('test', () => root);
    const staged = await swapper.stage('a');
    writeMarker(staged, 'v2');

    const swap = await swapper.swapIn('a', staged);
    await swap.commit();

    expect(readMarker(path.join(root, 'a'))).toBe('v2');
    expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
  });

  it('swapIn over an earlier copy then rollBack restores the earlier copy', async () => {
    writeMarker(path.join(root, 'a'), 'v1');
    const swapper = createStagedSwap('test', () => root);
    const staged = await swapper.stage('a');
    writeMarker(staged, 'v2');
    fs.writeFileSync(path.join(staged, 'extra.txt'), 'only-in-v2');

    const swap = await swapper.swapIn('a', staged);
    await swap.rollBack();

    expect(readMarker(path.join(root, 'a'))).toBe('v1');
    expect(fs.existsSync(path.join(root, 'a', 'extra.txt'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
  });

  it('swapIn with no earlier copy then rollBack removes the new folder', async () => {
    const swapper = createStagedSwap('test', () => root);
    const staged = await swapper.stage('a');
    writeMarker(staged, 'v1');

    const swap = await swapper.swapIn('a', staged);
    await swap.rollBack();

    expect(fs.existsSync(path.join(root, 'a'))).toBe(false);
  });

  it('puts the earlier copy back when the second rename of swapIn fails', async () => {
    writeMarker(path.join(root, 'a'), 'v1');
    const swapper = createStagedSwap('test', () => root);
    const staged = await swapper.stage('a');
    writeMarker(staged, 'v2');

    const realRename = fsPromises.rename.bind(fsPromises);
    let renameCalls = 0;
    jest.spyOn(fsPromises, 'rename').mockImplementation(async (oldPath, newPath) => {
      renameCalls++;
      if (renameCalls === 2) {
        throw new Error('simulated second rename failure');
      }
      return realRename(oldPath, newPath);
    });

    await expect(swapper.swapIn('a', staged)).rejects.toThrow('simulated second rename failure');
    expect(readMarker(path.join(root, 'a'))).toBe('v1');
    expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
  });

  it('recoverInterrupted restores leftover .previous entries and removes leftover .staging folders', async () => {
    writeMarker(path.join(root, '.previous', 'a'), 'v1-good');
    writeMarker(path.join(root, 'a'), 'v2-half');
    writeMarker(path.join(root, '.staging', 'b-123'), 'staged-b');

    const swapper = createStagedSwap('test', () => root);
    const outcome = await swapper.recoverInterrupted();

    expect(outcome).toEqual({ restored: ['a'], stagingRemoved: ['b-123'], skippedHeld: [], failed: [] });
    expect(readMarker(path.join(root, 'a'))).toBe('v1-good');
    expect(fs.readdirSync(path.join(root, '.previous'))).toEqual([]);
    expect(fs.readdirSync(path.join(root, '.staging'))).toEqual([]);
  });

  it('recoverInterrupted leaves an in-flight swap and its staging folders alone', async () => {
    writeMarker(path.join(root, 'a'), 'v1');
    const swapper = createStagedSwap('test', () => root);
    const staged = await swapper.stage('a');
    writeMarker(staged, 'v2');
    // Another staging folder belonging to 'a' while 'a' is in flight.
    const extraStaged = path.join(root, '.staging', 'a-0123456789ab');
    writeMarker(extraStaged, 'extra');

    const swap = await swapper.swapIn('a', staged);
    const outcome = await swapper.recoverInterrupted();

    expect(outcome).toEqual({ restored: [], stagingRemoved: [], skippedHeld: [], failed: [] });
    expect(readMarker(path.join(root, 'a'))).toBe('v2');
    expect(fs.existsSync(extraStaged)).toBe(true);

    await swap.commit();
  });

  it('recoverInterrupted does nothing in the job child', async () => {
    writeMarker(path.join(root, '.previous', 'a'), 'v1');
    writeMarker(path.join(root, '.staging', 'b-123'), 'staged');

    const before = process.env.QUILLTAP_JOB_CHILD;
    process.env.QUILLTAP_JOB_CHILD = '1';
    try {
      const swapper = createStagedSwap('test', () => root);
      const outcome = await swapper.recoverInterrupted();
      expect(outcome).toEqual({ restored: [], stagingRemoved: [], skippedHeld: [], failed: [] });
      expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(true);
      expect(fs.existsSync(path.join(root, '.staging', 'b-123'))).toBe(true);
    } finally {
      if (before === undefined) delete process.env.QUILLTAP_JOB_CHILD;
      else process.env.QUILLTAP_JOB_CHILD = before;
    }
  });

  it('discard does not throw for a folder that is already gone', async () => {
    const swapper = createStagedSwap('test', () => root);
    await expect(swapper.discard(path.join(root, '.staging', 'missing-000000000000'))).resolves.toBeUndefined();
  });

  it('keeps in-flight marks separate across different roots with the same dirName', async () => {
    const rootA = path.join(tempRoot, 'root-a');
    const rootB = path.join(tempRoot, 'root-b');
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });

    writeMarker(path.join(rootA, 'a'), 'a-v1');
    writeMarker(path.join(rootB, '.previous', 'a'), 'b-v1');
    writeMarker(path.join(rootB, 'a'), 'b-broken');

    const swapperA = createStagedSwap('a', () => rootA);
    const swapperB = createStagedSwap('b', () => rootB);

    const stagedA = await swapperA.stage('a');
    writeMarker(stagedA, 'a-v2');
    const swapA = await swapperA.swapIn('a', stagedA);

    const outcomeB = await swapperB.recoverInterrupted();
    expect(outcomeB).toEqual({ restored: ['a'], stagingRemoved: [], skippedHeld: [], failed: [] });
    expect(readMarker(path.join(rootB, 'a'))).toBe('b-v1');
    expect(readMarker(path.join(rootA, 'a'))).toBe('a-v2');

    await swapA.commit();
  });

  it('moveOut moves the folder to .previous and commit removes it (S15.P10)', async () => {
    writeMarker(path.join(root, 'a'), 'v1');
    const swapper = createStagedSwap('test', () => root);

    const swap = await swapper.moveOut('a');
    expect(fs.existsSync(path.join(root, 'a'))).toBe(false);
    expect(readMarker(path.join(root, '.previous', 'a'))).toBe('v1');

    await swap.commit();
    expect(fs.existsSync(path.join(root, 'a'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
  });

  it('moveOut then rollBack puts the folder back intact (S15.P10)', async () => {
    writeMarker(path.join(root, 'a'), 'v1');
    const swapper = createStagedSwap('test', () => root);

    const swap = await swapper.moveOut('a');
    expect(fs.existsSync(path.join(root, 'a'))).toBe(false);

    await swap.rollBack();
    expect(readMarker(path.join(root, 'a'))).toBe('v1');
    expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
  });

  it('moveOut marks the folder in flight so recoverInterrupted leaves it alone (S15.P10)', async () => {
    writeMarker(path.join(root, 'a'), 'v1');
    const swapper = createStagedSwap('test', () => root);

    const swap = await swapper.moveOut('a');
    const outcome = await swapper.recoverInterrupted();
    expect(outcome).toEqual({ restored: [], stagingRemoved: [], skippedHeld: [], failed: [] });
    expect(fs.existsSync(path.join(root, 'a'))).toBe(false);
    expect(readMarker(path.join(root, '.previous', 'a'))).toBe('v1');

    await swap.commit();
  });

  describe('a swap settles once', () => {
    /** Fail the recursive delete of anything under `.staging`, after removing one file from it, as a real partial delete does. */
    function failDeletesInStaging(): jest.SpyInstance {
      const realRm = fsPromises.rm.bind(fsPromises);
      return jest.spyOn(fsPromises, 'rm').mockImplementation(async (target, options) => {
        const text = String(target);
        if (text.includes(`${path.sep}.staging${path.sep}`)) {
          fs.rmSync(path.join(text, 'marker.txt'), { force: true });
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return realRm(target, options);
      });
    }

    it('commit does not throw when the previous copy cannot be deleted, and a roll back after it leaves the new copy alone', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      writeMarker(staged, 'v2');
      const swap = await swapper.swapIn('a', staged);

      const rmSpy = failDeletesInStaging();
      await expect(swap.commit()).resolves.toBeUndefined();
      rmSpy.mockRestore();

      await swap.rollBack();
      expect(readMarker(path.join(root, 'a'))).toBe('v2');
      expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
    });

    it('a previous copy that commit could not delete is discarded by the next recovery, never put back', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      writeMarker(staged, 'v2');
      const swap = await swapper.swapIn('a', staged);

      const rmSpy = failDeletesInStaging();
      await swap.commit();
      rmSpy.mockRestore();
      expect(fs.readdirSync(path.join(root, '.staging'))).toHaveLength(1);

      const outcome = await swapper.recoverInterrupted();
      expect(outcome.restored).toEqual([]);
      expect(outcome.stagingRemoved).toHaveLength(1);
      expect(readMarker(path.join(root, 'a'))).toBe('v2');
    });

    it('a move out whose commit could not delete the folder does not bring it back on roll back or recovery', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      const swapper = createStagedSwap('test', () => root);
      const swap = await swapper.moveOut('a');

      const rmSpy = failDeletesInStaging();
      await swap.commit();
      rmSpy.mockRestore();

      await swap.rollBack();
      expect(fs.existsSync(path.join(root, 'a'))).toBe(false);
      const outcome = await swapper.recoverInterrupted();
      expect(outcome.restored).toEqual([]);
      expect(fs.existsSync(path.join(root, 'a'))).toBe(false);
    });

    it('a second roll back does nothing', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      writeMarker(staged, 'v2');
      const swap = await swapper.swapIn('a', staged);

      await swap.rollBack();
      await swap.rollBack();
      expect(readMarker(path.join(root, 'a'))).toBe('v1');
    });

    it('roll back tries once more when its first attempt fails, and clears the in-flight mark', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      writeMarker(staged, 'v2');
      const swap = await swapper.swapIn('a', staged);

      const realRename = fsPromises.rename.bind(fsPromises);
      const renameSpy = jest
        .spyOn(fsPromises, 'rename')
        .mockRejectedValueOnce(Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' }))
        .mockImplementation((from, to) => realRename(from, to));
      await swap.rollBack();
      renameSpy.mockRestore();
      expect(readMarker(path.join(root, 'a'))).toBe('v1');

      // The mark is gone: a leftover in .previous is now recovery's to restore.
      writeMarker(path.join(root, '.previous', 'a'), 'older');
      const outcome = await swapper.recoverInterrupted();
      expect(outcome.restored).toEqual(['a']);
    });

    it('roll back that fails twice throws, and can be tried again', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      writeMarker(staged, 'v2');
      const swap = await swapper.swapIn('a', staged);

      const renameSpy = jest
        .spyOn(fsPromises, 'rename')
        .mockRejectedValue(Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' }));
      await expect(swap.rollBack()).rejects.toThrow('EBUSY');
      renameSpy.mockRestore();
      expect(readMarker(path.join(root, '.previous', 'a'))).toBe('v1');

      await swap.rollBack();
      expect(readMarker(path.join(root, 'a'))).toBe('v1');
    });
  });

  it('moveOut of a folder that is not there throws before touching .previous', async () => {
    writeMarker(path.join(root, '.previous', 'a'), 'only-copy');
    const swapper = createStagedSwap('test', () => root);

    await expect(swapper.moveOut('a')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(readMarker(path.join(root, '.previous', 'a'))).toBe('only-copy');

    // The mark was cleared, so recovery puts the only copy back.
    const outcome = await swapper.recoverInterrupted();
    expect(outcome.restored).toEqual(['a']);
    expect(readMarker(path.join(root, 'a'))).toBe('only-copy');
  });

  describe('the lock on disk (#1454, #1457)', () => {
    const DEAD_PID = 2 ** 22 + 4321;

    function lockPathFor(dirName: string): string {
      return path.join(root, '.locks', `${dirName}.lock`);
    }

    function writeLock(dirName: string, pid: number, startedAt = new Date().toISOString()): void {
      const file = lockPathFor(dirName);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({ pid, hostname: os.hostname(), startedAt, lastHeartbeat: startedAt }),
        'utf-8',
      );
    }

    beforeEach(() => {
      jest.mocked(pidLooksLikeNode).mockReset().mockReturnValue(true);
      jest.mocked(sleep).mockReset().mockResolvedValue(undefined);
    });

    it('stage marks the folder in flight so recoverInterrupted leaves its staging folder alone (#1454)', async () => {
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      writeMarker(staged, 'downloading');

      const outcome = await swapper.recoverInterrupted();
      expect(outcome.stagingRemoved).toEqual([]);
      expect(fs.existsSync(staged)).toBe(true);
      expect(readMarker(staged)).toBe('downloading');

      await swapper.discard(staged);
    });

    it('stage creates .locks/<a>.lock naming this process and discard removes it', async () => {
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');

      expect(fs.existsSync(lockPathFor('a'))).toBe(true);
      const record = JSON.parse(fs.readFileSync(lockPathFor('a'), 'utf-8'));
      expect(record.pid).toBe(process.pid);
      expect(record.hostname).toBe(os.hostname());
      expect(record.lastHeartbeat).toBe(record.startedAt);

      await swapper.discard(staged);
      expect(fs.existsSync(lockPathFor('a'))).toBe(false);
    });

    it('removes the lock after commit, after rollBack, and after a swapIn whose rename fails', async () => {
      const swapper = createStagedSwap('test', () => root);

      // commit
      let staged = await swapper.stage('a');
      expect(fs.existsSync(lockPathFor('a'))).toBe(true);
      writeMarker(staged, 'v1');
      let swap = await swapper.swapIn('a', staged);
      await swap.commit();
      expect(fs.existsSync(lockPathFor('a'))).toBe(false);

      // rollBack
      staged = await swapper.stage('a');
      expect(fs.existsSync(lockPathFor('a'))).toBe(true);
      writeMarker(staged, 'v2');
      swap = await swapper.swapIn('a', staged);
      await swap.rollBack();
      expect(fs.existsSync(lockPathFor('a'))).toBe(false);

      // failed swapIn rename
      staged = await swapper.stage('a');
      expect(fs.existsSync(lockPathFor('a'))).toBe(true);
      writeMarker(staged, 'v3');
      const realRename = fsPromises.rename.bind(fsPromises);
      let calls = 0;
      const renameSpy = jest.spyOn(fsPromises, 'rename').mockImplementation(async (oldPath, newPath) => {
        calls++;
        if (calls === 2) throw new Error('simulated second rename failure');
        return realRename(oldPath, newPath);
      });
      await expect(swapper.swapIn('a', staged)).rejects.toThrow('simulated second rename failure');
      renameSpy.mockRestore();
      expect(fs.existsSync(lockPathFor('a'))).toBe(false);
    });

    it('stage throws StagedSwapBusyError and creates nothing under .staging when a live holder holds the lock', async () => {
      writeLock('a', process.ppid);
      const swapper = createStagedSwap('test', () => root);

      const BusyCtor = (stagedSwapModule as Record<string, unknown>).StagedSwapBusyError as
        | (new (...args: never[]) => Error & { code: string; dirName: string })
        | undefined;
      expect(typeof BusyCtor).toBe('function');

      await expect(swapper.stage('a')).rejects.toMatchObject({
        code: 'BUSY',
        dirName: 'a',
      });
      expect(fs.existsSync(path.join(root, '.staging'))).toBe(false);
    });

    it('moveOut throws StagedSwapBusyError and leaves the folder untouched when a live holder holds the lock', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      writeLock('a', process.ppid);
      const swapper = createStagedSwap('test', () => root);

      await expect(swapper.moveOut('a')).rejects.toMatchObject({
        code: 'BUSY',
        dirName: 'a',
      });
      expect(readMarker(path.join(root, 'a'))).toBe('v1');
      expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
    });

    it('stage replaces a dead holder lock with one naming this process', async () => {
      writeLock('a', DEAD_PID);
      const swapper = createStagedSwap('test', () => root);

      const staged = await swapper.stage('a');
      const record = JSON.parse(fs.readFileSync(lockPathFor('a'), 'utf-8'));
      expect(record.pid).toBe(process.pid);
      await swapper.discard(staged);
    });

    it('recoverInterrupted waits up to ~2 seconds then puts a still-held folder in skippedHeld without restoring it', async () => {
      writeMarker(path.join(root, '.previous', 'a'), 'v1');
      writeMarker(path.join(root, 'a'), 'v2');
      writeLock('a', process.ppid);

      const swapper = createStagedSwap('test', () => root);
      const outcome = (await swapper.recoverInterrupted()) as {
        restored: string[];
        stagingRemoved: string[];
        skippedHeld?: string[];
      };

      expect(outcome.restored).toEqual([]);
      expect(outcome.skippedHeld).toEqual(['a']);
      expect(readMarker(path.join(root, 'a'))).toBe('v2');
      expect(readMarker(path.join(root, '.previous', 'a'))).toBe('v1');
      expect(jest.mocked(sleep).mock.calls.length).toBeGreaterThanOrEqual(15);
    });

    it('recoverInterrupted does not restore when the holder releases its lock and finishes during the wait', async () => {
      writeMarker(path.join(root, '.previous', 'a'), 'v1');
      writeMarker(path.join(root, 'a'), 'v2');
      writeLock('a', process.ppid);

      let ticks = 0;
      jest.mocked(sleep).mockImplementation(async () => {
        ticks++;
        if (ticks === 3) {
          // Holder commits: deletes .previous/a and releases its lock.
          fs.rmSync(path.join(root, '.previous', 'a'), { recursive: true, force: true });
          fs.rmSync(lockPathFor('a'), { force: true });
        }
      });

      const swapper = createStagedSwap('test', () => root);
      const outcome = (await swapper.recoverInterrupted()) as {
        restored: string[];
        stagingRemoved: string[];
        skippedHeld?: string[];
      };

      expect(outcome.restored).toEqual([]);
      expect(outcome.skippedHeld).toEqual([]);
      expect(readMarker(path.join(root, 'a'))).toBe('v2');
    });

    it('recoverInterrupted restores .previous and removes the lock when the holder is dead', async () => {
      writeMarker(path.join(root, '.previous', 'a'), 'v1');
      writeMarker(path.join(root, 'a'), 'v2-half');
      writeLock('a', DEAD_PID);

      const swapper = createStagedSwap('test', () => root);
      const outcome = (await swapper.recoverInterrupted()) as {
        restored: string[];
        stagingRemoved: string[];
        skippedHeld?: string[];
      };

      expect(outcome.restored).toEqual(['a']);
      expect(outcome.skippedHeld).toEqual([]);
      expect(readMarker(path.join(root, 'a'))).toBe('v1');
      expect(fs.existsSync(lockPathFor('a'))).toBe(false);
    });

    it('stage refuses .locks as a folder name', async () => {
      const swapper = createStagedSwap('test', () => root);
      await expect(swapper.stage('.locks')).rejects.toThrow();
    });

    it('moveOut leaves the folder in place and clears the lock and in-flight mark when rename fails (#1463)', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      const swapper = createStagedSwap('test', () => root);

      const renameSpy = jest
        .spyOn(fsPromises, 'rename')
        .mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }));

      await expect(swapper.moveOut('a')).rejects.toThrow('EBUSY');
      renameSpy.mockRestore();

      expect(readMarker(path.join(root, 'a'))).toBe('v1');
      expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
      expect(fs.existsSync(lockPathFor('a'))).toBe(false);

      // The in-flight mark is gone: a leftover staging folder for 'a' is now cleaned by recovery.
      writeMarker(path.join(root, '.staging', 'a-000000000000'), 'leftover');
      const outcome = await swapper.recoverInterrupted();
      expect(outcome.stagingRemoved).toEqual(['a-000000000000']);
    });

    // The cases below were each reproduced against the first version of the
    // lock, whose recovery looked at a lock without taking it.

    it('recovery does not delete a folder whose swap in another process finished while it waited on a different folder', async () => {
      const swapper = createStagedSwap('test', () => root);
      // Two swaps under way in another live process.
      writeMarker(path.join(root, 'aaa'), 'aaa-new');
      writeMarker(path.join(root, '.previous', 'aaa'), 'aaa-old');
      writeLock('aaa', process.ppid);
      writeMarker(path.join(root, 'moss'), 'moss-new');
      writeMarker(path.join(root, '.previous', 'moss'), 'moss-old');
      writeLock('moss', process.ppid);

      // While recovery waits on `aaa`, the other process commits `moss`.
      jest.mocked(sleep).mockImplementationOnce(async () => {
        fs.rmSync(path.join(root, '.previous', 'moss'), { recursive: true });
        fs.unlinkSync(lockPathFor('moss'));
      });

      const outcome = await swapper.recoverInterrupted();

      expect(outcome.skippedHeld).toEqual(['aaa']);
      expect(outcome.restored).toEqual([]);
      expect(outcome.failed).toEqual([]);
      expect(readMarker(path.join(root, 'moss'))).toBe('moss-new');
      expect(readMarker(path.join(root, 'aaa'))).toBe('aaa-new');
    });

    it('recovery does not delete a folder whose swap in this process finished while it waited on a different folder', async () => {
      const swapper = createStagedSwap('test', () => root);
      writeMarker(path.join(root, 'aaa'), 'aaa-new');
      writeMarker(path.join(root, '.previous', 'aaa'), 'aaa-old');
      writeLock('aaa', process.ppid);

      writeMarker(path.join(root, 'moss'), 'moss-old');
      const staged = await swapper.stage('moss');
      writeMarker(staged, 'moss-new');
      const swap = await swapper.swapIn('moss', staged);

      let committed: Promise<void> | undefined;
      jest.mocked(sleep).mockImplementationOnce(async () => {
        committed = swap.commit();
        await committed;
      });

      const outcome = await swapper.recoverInterrupted();
      await committed;

      expect(outcome.restored).toEqual([]);
      expect(readMarker(path.join(root, 'moss'))).toBe('moss-new');
    });

    it('two recoveries at once restore a leftover folder once and neither loses it', async () => {
      for (let round = 0; round < 25; round++) {
        fs.rmSync(path.join(root, 'a'), { recursive: true, force: true });
        writeMarker(path.join(root, '.previous', 'a'), 'old');
        const one = createStagedSwap('test', () => root);
        const two = createStagedSwap('test', () => root);

        const outcomes = await Promise.all([one.recoverInterrupted(), two.recoverInterrupted()]);

        expect(readMarker(path.join(root, 'a'))).toBe('old');
        expect(outcomes.flatMap((o) => o.restored)).toEqual(['a']);
        expect(outcomes.flatMap((o) => o.failed)).toEqual([]);
        expect(fs.existsSync(lockPathFor('a'))).toBe(false);
      }
    });

    it('a stage that starts while recovery waits on another folder keeps its staging folder and its lock', async () => {
      const swapper = createStagedSwap('test', () => root);
      writeMarker(path.join(root, '.staging', 'aaa-000000000000'), 'leftover');
      writeMarker(path.join(root, '.previous', 'zzz'), 'zzz-old');
      writeLock('zzz', process.ppid);

      let staged = '';
      jest.mocked(sleep).mockImplementationOnce(async () => {
        staged = await swapper.stage('aaa');
        writeMarker(staged, 'downloading');
      });

      const outcome = await swapper.recoverInterrupted();

      expect(outcome.stagingRemoved).toEqual(['aaa-000000000000']);
      expect(readMarker(staged)).toBe('downloading');
      expect(JSON.parse(fs.readFileSync(lockPathFor('aaa'), 'utf-8')).pid).toBe(process.pid);
      await swapper.discard(staged);
    });

    it('recovery does not remove the lock of a swap this process started after another holder released it', async () => {
      const swapper = createStagedSwap('test', () => root);
      writeMarker(path.join(root, 'moss'), 'moss-new');
      writeMarker(path.join(root, '.previous', 'moss'), 'moss-old');
      writeLock('moss', process.ppid);

      // The other process commits and releases; this process stages `moss`
      // before recovery looks again.
      let staged = '';
      jest.mocked(sleep).mockImplementationOnce(async () => {
        fs.rmSync(path.join(root, '.previous', 'moss'), { recursive: true });
        fs.unlinkSync(lockPathFor('moss'));
        staged = await swapper.stage('moss');
      });

      const outcome = await swapper.recoverInterrupted();

      expect(outcome.restored).toEqual([]);
      expect(fs.existsSync(staged)).toBe(true);
      expect(JSON.parse(fs.readFileSync(lockPathFor('moss'), 'utf-8')).pid).toBe(process.pid);
      await swapper.discard(staged);
    });

    it('a second stage of the same folder in this process is refused until the first is settled', async () => {
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      const lockBefore = fs.readFileSync(lockPathFor('a'), 'utf-8');

      await expect(swapper.stage('a')).rejects.toBeInstanceOf(stagedSwapModule.StagedSwapBusyError);
      await expect(swapper.moveOut('a')).rejects.toBeInstanceOf(stagedSwapModule.StagedSwapBusyError);
      expect(fs.readFileSync(lockPathFor('a'), 'utf-8')).toBe(lockBefore);
      expect(fs.readdirSync(path.join(root, '.staging'))).toHaveLength(1);

      await swapper.discard(staged);
      await swapper.discard(await swapper.stage('a'));
    });

    it('discard after a failed swapIn leaves a lock another holder has taken since', async () => {
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      fs.rmSync(staged, { recursive: true });
      await expect(swapper.swapIn('a', staged)).rejects.toThrow();
      expect(fs.existsSync(lockPathFor('a'))).toBe(false);

      writeLock('a', process.ppid);
      const theirs = fs.readFileSync(lockPathFor('a'), 'utf-8');
      await swapper.discard(staged);

      expect(fs.readFileSync(lockPathFor('a'), 'utf-8')).toBe(theirs);
    });

    it('a release removes only the lock this process wrote', async () => {
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      // Another holder's lock is on disk in place of ours (a wrong removal elsewhere).
      writeLock('a', process.ppid);
      const theirs = fs.readFileSync(lockPathFor('a'), 'utf-8');

      await swapper.discard(staged);

      expect(fs.readFileSync(lockPathFor('a'), 'utf-8')).toBe(theirs);
    });

    it('one folder whose lock cannot be read does not stop the others from being recovered', async () => {
      const swapper = createStagedSwap('test', () => root);
      writeMarker(path.join(root, '.previous', 'a'), 'a-old');
      writeMarker(path.join(root, '.previous', 'b'), 'b-old');
      fs.mkdirSync(lockPathFor('a'), { recursive: true });

      const outcome = await swapper.recoverInterrupted();

      expect(outcome.failed).toEqual(['a']);
      expect(outcome.restored).toEqual(['b']);
      expect(readMarker(path.join(root, 'b'))).toBe('b-old');
      expect(readMarker(path.join(root, '.previous', 'a'))).toBe('a-old');
    });

    it('a lock file with nothing readable in it is held while it is new and taken once it has settled', async () => {
      const swapper = createStagedSwap('test', () => root);
      fs.mkdirSync(path.dirname(lockPathFor('a')), { recursive: true });
      fs.writeFileSync(lockPathFor('a'), '');
      await expect(swapper.stage('a')).rejects.toBeInstanceOf(stagedSwapModule.StagedSwapBusyError);

      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(lockPathFor('a'), old, old);
      const staged = await swapper.stage('a');
      expect(JSON.parse(fs.readFileSync(lockPathFor('a'), 'utf-8')).pid).toBe(process.pid);
      await swapper.discard(staged);
    });

    it('swapIn adopts a previous copy an interrupted swap left when nothing is installed, so recovery cannot put it back over the new one', async () => {
      const swapper = createStagedSwap('test', () => root);
      writeMarker(path.join(root, '.previous', 'a'), 'old');

      let staged = await swapper.stage('a');
      writeMarker(staged, 'new');
      let swap = await swapper.swapIn('a', staged);
      await swap.commit();

      expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
      expect((await swapper.recoverInterrupted()).restored).toEqual([]);
      expect(readMarker(path.join(root, 'a'))).toBe('new');

      // Rolled back, the adopted copy is what comes back.
      fs.rmSync(path.join(root, 'a'), { recursive: true });
      writeMarker(path.join(root, '.previous', 'a'), 'old');
      staged = await swapper.stage('a');
      writeMarker(staged, 'newer');
      swap = await swapper.swapIn('a', staged);
      await swap.rollBack();
      expect(readMarker(path.join(root, 'a'))).toBe('old');
    });

    it('swapIn rejects and releases the lock when lstat of the installed folder fails with EACCES (#1467)', async () => {
      writeMarker(path.join(root, 'a'), 'v1');
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      writeMarker(staged, 'v2');

      const targetPath = path.join(root, 'a');
      const realLstat = fsPromises.lstat.bind(fsPromises);
      const lstatSpy = jest.spyOn(fsPromises, 'lstat').mockImplementation(async (p, opts) => {
        if (String(p) === targetPath) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return realLstat(p, opts);
      });

      try {
        await expect(swapper.swapIn('a', staged)).rejects.toMatchObject({ code: 'EACCES' });
      } finally {
        lstatSpy.mockRestore();
      }

      expect(readMarker(targetPath)).toBe('v1');
      expect(fs.existsSync(lockPathFor('a'))).toBe(false);

      const nextStaged = await swapper.stage('a');
      await swapper.discard(nextStaged);
    });

    it('recoverInterrupted records a folder in failed and keeps its target intact when lstat of .previous/<name> fails with EACCES (#1467)', async () => {
      writeMarker(path.join(root, 'a'), 'a-current');
      writeMarker(path.join(root, '.previous', 'a'), 'a-old');
      writeMarker(path.join(root, '.previous', 'b'), 'b-old');

      const prevA = path.join(root, '.previous', 'a');
      const realLstat = fsPromises.lstat.bind(fsPromises);
      const lstatSpy = jest.spyOn(fsPromises, 'lstat').mockImplementation(async (p, opts) => {
        if (String(p) === prevA) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return realLstat(p, opts);
      });

      const swapper = createStagedSwap('test', () => root);
      let outcome: Awaited<ReturnType<typeof swapper.recoverInterrupted>>;
      try {
        outcome = await swapper.recoverInterrupted();
      } finally {
        lstatSpy.mockRestore();
      }

      expect(outcome.failed).toEqual(['a']);
      expect(outcome.restored).toEqual(['b']);
      expect(readMarker(prevA)).toBe('a-old');
      expect(readMarker(path.join(root, 'a'))).toBe('a-current');
      expect(readMarker(path.join(root, 'b'))).toBe('b-old');
    });

    it('swapIn installs the staged copy with no previous when nothing is at the target (#1467)', async () => {
      const swapper = createStagedSwap('test', () => root);
      const staged = await swapper.stage('a');
      writeMarker(staged, 'v1');

      const swap = await swapper.swapIn('a', staged);
      expect(fs.existsSync(path.join(root, '.previous', 'a'))).toBe(false);
      await swap.rollBack();
      expect(fs.existsSync(path.join(root, 'a'))).toBe(false);
    });

    it('recoverInterrupted removes an old temp file left in .locks (#1466)', async () => {
      const tmpPath = path.join(root, '.locks', 'a.lock.12345.0123abcd.tmp');
      fs.mkdirSync(path.dirname(tmpPath), { recursive: true });
      fs.writeFileSync(tmpPath, 'partial', 'utf-8');
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(tmpPath, old, old);

      const swapper = createStagedSwap('test', () => root);
      await swapper.recoverInterrupted();

      expect(fs.existsSync(tmpPath)).toBe(false);
    });

    it('recoverInterrupted leaves a new temp file in .locks alone (#1466)', async () => {
      const tmpPath = path.join(root, '.locks', 'a.lock.12345.0123abcd.tmp');
      fs.mkdirSync(path.dirname(tmpPath), { recursive: true });
      fs.writeFileSync(tmpPath, 'partial', 'utf-8');

      const swapper = createStagedSwap('test', () => root);
      await swapper.recoverInterrupted();

      expect(fs.existsSync(tmpPath)).toBe(true);
    });

    it('recoverInterrupted leaves .lock.claim and unrelated files in .locks alone (#1466)', async () => {
      const claimPath = path.join(root, '.locks', 'a.lock.claim');
      const notesPath = path.join(root, '.locks', 'notes.txt');
      fs.mkdirSync(path.dirname(claimPath), { recursive: true });
      fs.writeFileSync(claimPath, 'claim', 'utf-8');
      fs.writeFileSync(notesPath, 'notes', 'utf-8');
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(claimPath, old, old);
      fs.utimesSync(notesPath, old, old);

      const swapper = createStagedSwap('test', () => root);
      await swapper.recoverInterrupted();

      expect(fs.existsSync(claimPath)).toBe(true);
      expect(fs.existsSync(notesPath)).toBe(true);
    });

    it('recoverInterrupted removes an old temp file beside a held lock while keeping the lock (#1466)', async () => {
      writeLock('a', process.ppid);
      const tmpPath = path.join(root, '.locks', 'a.lock.12345.0123abcd.tmp');
      fs.writeFileSync(tmpPath, 'partial', 'utf-8');
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(tmpPath, old, old);

      const swapper = createStagedSwap('test', () => root);
      await swapper.recoverInterrupted();

      expect(fs.existsSync(tmpPath)).toBe(false);
      expect(fs.existsSync(lockPathFor('a'))).toBe(true);
    });
  });

  it.each(['', '.', '..', 'a/b', 'a\\b', '.staging', '.previous'])(
    'refuses %p as a folder name before touching the disk',
    async (bad) => {
      const swapper = createStagedSwap('test', () => root);
      await expect(swapper.stage(bad)).rejects.toThrow('Not a folder name');
      await expect(swapper.swapIn(bad, path.join(root, 'x'))).rejects.toThrow('Not a folder name');
      await expect(swapper.moveOut(bad)).rejects.toThrow('Not a folder name');
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );
});
