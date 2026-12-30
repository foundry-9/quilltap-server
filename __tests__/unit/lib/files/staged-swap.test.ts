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

import { createStagedSwap } from '@/lib/files/staged-swap';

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

    expect(outcome).toEqual({ restored: ['a'], stagingRemoved: ['b-123'] });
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
    const extraStaged = await swapper.stage('a');

    const swap = await swapper.swapIn('a', staged);
    const outcome = await swapper.recoverInterrupted();

    expect(outcome).toEqual({ restored: [], stagingRemoved: [] });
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
      expect(outcome).toEqual({ restored: [], stagingRemoved: [] });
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
    expect(outcomeB).toEqual({ restored: ['a'], stagingRemoved: [] });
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
    expect(outcome).toEqual({ restored: [], stagingRemoved: [] });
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
