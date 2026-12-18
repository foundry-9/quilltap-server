/**
 * Where the retired 4.4 `_general/` sweeps left a file's bytes (#721): the
 * three archive directories, tried only when nothing is at the row's own key.
 *
 * Guards: migrations/lib/sweep-archives.ts
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { findSweepArchivedKey, sweepArchiveCandidates } from '@/migrations/lib/sweep-archives';

let filesDir: string;

function put(key: string) {
  const target = path.join(filesDir, key);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'bytes');
}

beforeEach(() => {
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-archives-'));
});

afterEach(() => {
  fs.rmSync(filesDir, { recursive: true, force: true });
});

describe('findSweepArchivedKey', () => {
  it('answers null while the bytes are still at the key', () => {
    put('_general/notes/plan.md');
    put('_general/_uploads_archive/notes/plan.md');
    expect(findSweepArchivedKey(filesDir, '_general/notes/plan.md')).toBeNull();
  });

  it('finds a file the last sweep moved, at the same relative path', () => {
    put('_general/_uploads_archive/notes/plan.md');
    expect(findSweepArchivedKey(filesDir, '_general/notes/plan.md')).toBe('_general/_uploads_archive/notes/plan.md');
  });

  it('finds a story background in the renamed directory, including a second pass', () => {
    put('_general/story-backgrounds_archive_v2/dusk.webp');
    expect(findSweepArchivedKey(filesDir, '_general/story-backgrounds/dusk.webp')).toBe('_general/story-backgrounds_archive_v2/dusk.webp');
  });

  it('finds a generated picture from the top of _general/', () => {
    put('_general/_generated_archive/generated_17.webp');
    expect(findSweepArchivedKey(filesDir, '_general/generated_17.webp')).toBe('_general/_generated_archive/generated_17.webp');
  });

  it('answers null for a key no sweep handled, a missing key and a file in no archive', () => {
    put('_uploads_archive/project/plan.md');
    expect(findSweepArchivedKey(filesDir, 'project-1/plan.md')).toBeNull();
    expect(findSweepArchivedKey(filesDir, null)).toBeNull();
    expect(findSweepArchivedKey(filesDir, '_general/nowhere.png')).toBeNull();
  });

  it('never looks outside the files directory or inside an archive for another archive', () => {
    expect(sweepArchiveCandidates(filesDir, '_general/../secret.txt')).toEqual([]);
    expect(sweepArchiveCandidates(filesDir, '_general/_uploads_archive/notes/plan.md')).toEqual([]);
    expect(sweepArchiveCandidates(filesDir, '_general/story-backgrounds_archive/dusk.webp')).toEqual([]);
  });
});
