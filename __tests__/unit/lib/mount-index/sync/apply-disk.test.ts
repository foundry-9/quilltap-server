/**
 * The disk half of the sync's applier changes only what the walk read (L310).
 * A real temporary folder. A save that lands while the applier is at work is
 * made from a hook on the call it lands next to; the engine's integration test
 * has the ones between the walk and the apply.
 *
 * Guards:
 *   - lib/mount-index/sync/apply-disk.ts
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { applyDiskAction, DiskRaceError } from '@/lib/mount-index/sync/apply-disk';
import { sha256OfString } from '@/lib/utils/sha256';
import type { SyncAction, WalkedFile } from '@/lib/mount-index/sync/types';

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-sync-apply-disk-'));
});

afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

const at = (relativePath: string) => path.join(dir, relativePath);
const put = (relativePath: string, text: string) => fs.writeFile(at(relativePath), text);
const read = (relativePath: string) => fs.readFile(at(relativePath), 'utf-8');
const walked = (relativePath: string, text: string): WalkedFile => ({ relativePath, sha256: sha256OfString(text) });
const act = (over: Partial<SyncAction>): SyncAction => ({
  kind: 'modify', side: 'disk', relativePath: 'tide.md', entryKind: 'file', ...over,
});

/** Save over `relativePath` right after its bytes were read for the comparison. */
function saveOnceRead(relativePath: string, text: string): void {
  const readFile = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<Buffer>;
  let saved = false;
  jest.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
    const bytes = await readFile(...args);
    if (!saved && String(args[0]).endsWith(relativePath)) {
      saved = true;
      await fs.writeFile(at(relativePath), text);
    }
    return bytes;
  }) as never);
}

describe('applyDiskAction', () => {
  it('writes over the file the walk read, and leaves nothing beside it', async () => {
    await put('tide.md', 'low');
    await applyDiskAction(dir, act({ expectedOnDisk: walked('tide.md', 'low') }), Buffer.from('high'));
    expect(await read('tide.md')).toBe('high');
    expect(await fs.readdir(dir)).toEqual(['tide.md']);
  });

  it('refuses a file that has gone since: its deletion is news for the next run', async () => {
    await expect(applyDiskAction(dir, act({ expectedOnDisk: walked('tide.md', 'low') }), Buffer.from('high')))
      .rejects.toBeInstanceOf(DiskRaceError);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('keeps a file saved while it was being compared, on a write', async () => {
    await put('tide.md', 'low');
    saveOnceRead('tide.md', 'neap tide');
    await expect(applyDiskAction(dir, act({ expectedOnDisk: walked('tide.md', 'low') }), Buffer.from('high')))
      .rejects.toBeInstanceOf(DiskRaceError);
    expect(await read('tide.md')).toBe('neap tide');
    expect(await fs.readdir(dir)).toEqual(['tide.md']);
  });

  it('and on a delete', async () => {
    await put('tide.md', 'low');
    saveOnceRead('tide.md', 'neap tide');
    await expect(applyDiskAction(dir, act({ kind: 'delete', expectedOnDisk: walked('tide.md', 'low') }), null))
      .rejects.toBeInstanceOf(DiskRaceError);
    expect(await read('tide.md')).toBe('neap tide');
  });

  it('deletes nothing it could not read', async () => {
    await put('tide.md', 'low');
    jest.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }));
    await expect(applyDiskAction(dir, act({ kind: 'delete', expectedOnDisk: walked('tide.md', 'low') }), null))
      .rejects.toThrow('EIO');
    expect(await read('tide.md')).toBe('low');
  });

  it('keeps a description file that arrived beside a file to be deleted, and the file', async () => {
    await put('harbour.png', 'picture');
    await put('harbour.png.description.md', 'new\n');
    await expect(applyDiskAction(
      dir, act({ kind: 'delete', relativePath: 'harbour.png', expectedOnDisk: walked('harbour.png', 'picture') }), null,
    )).rejects.toBeInstanceOf(DiskRaceError);
    expect((await fs.readdir(dir)).sort()).toEqual(['harbour.png', 'harbour.png.description.md']);
  });

  it('deletes a file whose description file has gone already', async () => {
    await put('harbour.png', 'picture');
    await applyDiskAction(dir, act({
      kind: 'delete', relativePath: 'harbour.png', expectedOnDisk: walked('harbour.png', 'picture'),
      expectedSidecar: walked('harbour.png.description.md', 'old\n'),
    }), null);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('writes a file whose name the store spells in other letters where the walk found it', async () => {
    // On a disk that ignores case both names are the file; on one that does not,
    // the store's spelling would be a second file beside it.
    await put('tide.md', 'low');
    await applyDiskAction(dir, act({ relativePath: 'Tide.md', expectedOnDisk: walked('tide.md', 'low') }), Buffer.from('high'));
    const names = await fs.readdir(dir);
    expect(names).toHaveLength(1);
    expect(await read(names[0])).toBe('high');
  });
});
