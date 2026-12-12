/**
 * The sync engine's disk boundary.
 *
 * The target directory is reached only through the disk adapter — the walk,
 * the applier and the manifest — so every path is re-resolved against the
 * target and refused if it escapes. A raw `fs` call anywhere else in the
 * engine (the orchestrator once read action bytes directly) skips that seam.
 *
 * Guards:
 *   - lib/mount-index/sync/apply-disk.ts (readDiskFile)
 *   - lib/mount-index/sync/*.ts (only the adapter modules import fs)
 *
 * @jest-environment node
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { readSourceFiles } from '../../../../helpers/source-tree';
import { DiskPathEscapeError, readDiskFile } from '@/lib/mount-index/sync/apply-disk';

const DISK_ADAPTER_MODULES = new Set(['apply-disk.ts', 'walk-disk.ts', 'manifest.ts']);
const FS_IMPORT = /from ['"](node:)?fs(\/promises)?['"]|import\(['"](node:)?fs(\/promises)?['"]\)|require\(['"](node:)?fs(\/promises)?['"]\)/;

describe('sync engine disk boundary', () => {
  it('only the disk adapter modules import fs', () => {
    // The sync modules sit directly in the folder; its subfolders are not scanned.
    const offenders = readSourceFiles({
      roots: ['lib/mount-index/sync'],
      extensions: ['.ts'],
      includeTests: true,
      exclude: [/^lib\/mount-index\/sync\/[^/]+\//],
    })
      .filter(({ rel }) => !DISK_ADAPTER_MODULES.has(path.basename(rel)))
      .filter(({ text }) => FS_IMPORT.test(text))
      .map(({ rel }) => path.basename(rel));
    expect(offenders).toEqual([]);
  });

  describe('readDiskFile', () => {
    let dir: string;

    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-sync-boundary-'));
    });

    afterEach(async () => {
      await fs.rm(dir, { recursive: true, force: true });
    });

    it('reads a file inside the target', async () => {
      await fs.mkdir(path.join(dir, 'chapters'));
      await fs.writeFile(path.join(dir, 'chapters/01.md'), 'Chapter the first');
      const bytes = await readDiskFile(dir, 'chapters/01.md');
      expect(bytes.toString('utf-8')).toBe('Chapter the first');
    });

    it('refuses a path that escapes the target', async () => {
      await expect(readDiskFile(dir, '../outside.md')).rejects.toBeInstanceOf(DiskPathEscapeError);
    });
  });
});
