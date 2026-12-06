/**
 * `isAnotherFileOnDisk`: whether a rename that changes only letter case would
 * replace a second file. The names cannot say (one file on macOS, two on
 * Linux); the inode can.
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { isAnotherFileOnDisk } from '@/lib/mount-index/same-disk-file';

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-same-file-'));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('isAnotherFileOnDisk', () => {
  it('is false when nothing is at the destination', async () => {
    await fs.writeFile(path.join(dir, 'notes.md'), 'a');
    await expect(isAnotherFileOnDisk(path.join(dir, 'notes.md'), path.join(dir, 'other.md'))).resolves.toBe(false);
  });

  it('is true when a different file is at the destination', async () => {
    await fs.writeFile(path.join(dir, 'notes.md'), 'a');
    await fs.writeFile(path.join(dir, 'other.md'), 'b');
    await expect(isAnotherFileOnDisk(path.join(dir, 'notes.md'), path.join(dir, 'other.md'))).resolves.toBe(true);
  });

  it('is false when the destination is the source under another name', async () => {
    await fs.writeFile(path.join(dir, 'notes.md'), 'a');
    await fs.link(path.join(dir, 'notes.md'), path.join(dir, 'alias.md'));
    await expect(isAnotherFileOnDisk(path.join(dir, 'notes.md'), path.join(dir, 'alias.md'))).resolves.toBe(false);
  });

  it('asks the disk about a case-only rename', async () => {
    const lower = path.join(dir, 'notes.md');
    const upper = path.join(dir, 'Notes.md');
    await fs.writeFile(lower, 'a');
    // Case-sensitive disk: the second write makes a second file. Case-insensitive: it rewrites the first.
    await fs.writeFile(upper, 'b');
    const twoFiles = (await fs.readdir(dir)).length === 2;
    await expect(isAnotherFileOnDisk(lower, upper)).resolves.toBe(twoFiles);
  });
});
