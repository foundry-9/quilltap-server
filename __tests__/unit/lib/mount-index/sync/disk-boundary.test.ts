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
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { defineFence } from '../../../../helpers/fence';
import { DiskPathEscapeError, readDiskFile } from '@/lib/mount-index/sync/apply-disk';

defineFence({
  name: 'only the disk adapter modules of the sync engine import fs',
  door: 'the disk adapter: apply-disk.ts, walk-disk.ts or manifest.ts',
  roots: ['lib/mount-index/sync'],
  extensions: ['.ts'],
  // The sync modules sit directly in the folder; its subfolders are not scanned.
  exclude: [/^lib\/mount-index\/sync\/[^/]+\//],
  sees: ['lib/mount-index/sync/apply-disk.ts', 'lib/mount-index/sync/walk-disk.ts', 'lib/mount-index/sync/manifest.ts'],
  find: /from ['"](?:node:)?fs(?:\/promises)?['"]|import\(['"](?:node:)?fs(?:\/promises)?['"]\)|require\(['"](?:node:)?fs(?:\/promises)?['"]\)/,
  allowed: {
    'lib/mount-index/sync/apply-disk.ts': 'the disk adapter: the applier',
    'lib/mount-index/sync/walk-disk.ts': 'the disk adapter: the walk',
    'lib/mount-index/sync/manifest.ts': 'the disk adapter: the manifest',
  },
  catches: [
    "import { promises as fs } from 'fs'",
    "import fs from 'node:fs/promises'",
    "const fs = await import('node:fs')",
    "const fs = require('fs')",
  ],
  passes: ["import { readDiskFile } from './apply-disk'", "import path from 'node:path'"],
});

describe('sync engine disk boundary', () => {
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
