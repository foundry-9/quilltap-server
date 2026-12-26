/**
 * Resolved-file helpers — the one door the operator document actions use to
 * touch a filesystem-backed document, so feature code never imports `fs`.
 * Runs against a real temp directory.
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import {
  statResolvedFile,
  moveResolvedFile,
  deleteResolvedFile,
  writeFileWithMtimeCheck,
  type ResolvedPath,
} from '@/lib/doc-edit/path-resolver';
import { getRepositories } from '@/lib/repositories/factory';

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({ getGeneralMountPointId: jest.fn() }));

let dir: string;

function resolvedAt(rel: string, overrides: Partial<ResolvedPath> = {}): ResolvedPath {
  return {
    absolutePath: path.join(dir, rel),
    scope: 'document_store',
    relativePath: rel,
    ...overrides,
  };
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-resolved-file-ops-'));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('statResolvedFile', () => {
  it('reports a file with its size and mtime', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'hello');
    const stat = await statResolvedFile(resolvedAt('a.md'));
    expect(stat).toMatchObject({ isFile: true, size: 5 });
    expect(stat?.mtime.getTime()).toBeGreaterThan(0);
  });

  it('reports a directory as not a file', async () => {
    await fs.mkdir(path.join(dir, 'sub'));
    expect((await statResolvedFile(resolvedAt('sub')))?.isFile).toBe(false);
  });

  it('returns null for a missing path and for a path under a file', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'x');
    expect(await statResolvedFile(resolvedAt('nope.md'))).toBeNull();
    expect(await statResolvedFile(resolvedAt('a.md/child'))).toBeNull();
  });

  it('returns null for a database-backed path without touching disk', async () => {
    expect(
      await statResolvedFile(resolvedAt('a.md', { mountType: 'database', absolutePath: '' })),
    ).toBeNull();
  });
});

describe('moveResolvedFile', () => {
  it('renames a file and creates the destination folder', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'body');
    await moveResolvedFile(resolvedAt('a.md'), resolvedAt('deep/er/b.md'));
    expect(await fs.readFile(path.join(dir, 'deep/er/b.md'), 'utf-8')).toBe('body');
    expect(await statResolvedFile(resolvedAt('a.md'))).toBeNull();
  });

  it('refuses a destination a file holds, and leaves both files as they were (#1109)', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'mine');
    await fs.writeFile(path.join(dir, 'b.md'), 'theirs');
    await expect(moveResolvedFile(resolvedAt('a.md'), resolvedAt('b.md')))
      .rejects.toMatchObject({ name: 'PathResolutionError', code: 'PATH_TAKEN' });
    expect(await fs.readFile(path.join(dir, 'a.md'), 'utf-8')).toBe('mine');
    expect(await fs.readFile(path.join(dir, 'b.md'), 'utf-8')).toBe('theirs');
  });
});

describe('deleteResolvedFile', () => {
  it('removes the file', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'x');
    await deleteResolvedFile(resolvedAt('a.md'));
    expect(await statResolvedFile(resolvedAt('a.md'))).toBeNull();
  });

  // The project's legacy directory, which is in no store, has only this delete (#1126).
  (process.platform === 'win32' ? it.skip : it)('removes a symbolic link and not the file it leads to', async () => {
    await fs.writeFile(path.join(dir, 'kept.md'), 'kept');
    await fs.symlink('kept.md', path.join(dir, 'a.md'));
    const link = resolvedAt('a.md', { absolutePath: path.join(dir, 'kept.md'), entryPath: path.join(dir, 'a.md') });

    await expect(deleteResolvedFile({ ...link, entryOutsideBase: true })).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    await deleteResolvedFile(link);

    expect(await fs.readdir(dir)).toEqual(['kept.md']);
  });
});

/**
 * A write into a folder-backed store whose folder is not there (an unmounted
 * drive) is refused: `mkdir -p` would otherwise build the store's tree on the
 * boot disk and call the write a success.
 */
describe('a create-only write', () => {
  it('writes the file when nothing is at the path', async () => {
    await writeFileWithMtimeCheck(resolvedAt('new.md'), '', undefined, { createOnly: true });
    expect(await fs.readFile(path.join(dir, 'new.md'), 'utf-8')).toBe('');
  });

  it('refuses a path a file holds and leaves the file as it was', async () => {
    await fs.writeFile(path.join(dir, 'chapter.md'), 'Chapter one.');
    await expect(writeFileWithMtimeCheck(resolvedAt('chapter.md'), '', undefined, { createOnly: true }))
      .rejects.toMatchObject({ name: 'PathResolutionError', code: 'PATH_TAKEN' });
    expect(await fs.readFile(path.join(dir, 'chapter.md'), 'utf-8')).toBe('Chapter one.');
  });

  it('refuses a file dated 1970 too: no time stands for "nothing there"', async () => {
    const held = path.join(dir, 'chapter (my copy).md');
    await fs.writeFile(held, 'An older copy.');
    await fs.utimes(held, new Date(0), new Date(0));
    await expect(writeFileWithMtimeCheck(resolvedAt('chapter (my copy).md'), 'Mine.', undefined, { createOnly: true }))
      .rejects.toMatchObject({ code: 'PATH_TAKEN' });
    expect(await fs.readFile(held, 'utf-8')).toBe('An older copy.');
  });

  it('still replaces a file when it is not asked for', async () => {
    await fs.writeFile(path.join(dir, 'chapter.md'), 'Chapter one.');
    await writeFileWithMtimeCheck(resolvedAt('chapter.md'), 'Chapter two.');
    expect(await fs.readFile(path.join(dir, 'chapter.md'), 'utf-8')).toBe('Chapter two.');
  });
});

describe('a store whose folder is missing', () => {
  let storeBase: string;
  const inStore = (rel: string): ResolvedPath => ({
    absolutePath: path.join(storeBase, rel),
    scope: 'document_store',
    mountPointId: 'mp-notes',
    mountPointName: 'Notes',
    mountType: 'filesystem',
    relativePath: rel,
  });

  beforeEach(() => {
    storeBase = path.join(dir, 'Volumes', 'Notes');
    jest.mocked(getRepositories).mockReturnValue({
      docMountPoints: { findById: jest.fn(async () => ({ id: 'mp-notes', basePath: storeBase, mountType: 'filesystem' })) },
    } as never);
  });

  it('refuses a write and creates nothing', async () => {
    await expect(writeFileWithMtimeCheck(inStore('lore/a.md'), 'body'))
      .rejects.toMatchObject({ name: 'PathResolutionError', code: 'STORE_UNAVAILABLE' });
    await expect(fs.access(storeBase)).rejects.toThrow();
  });

  it('refuses a move into it and leaves the source in place', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'body');
    await expect(moveResolvedFile(resolvedAt('a.md'), inStore('b.md')))
      .rejects.toMatchObject({ code: 'STORE_UNAVAILABLE' });
    await expect(fs.access(storeBase)).rejects.toThrow();
    expect(await fs.readFile(path.join(dir, 'a.md'), 'utf-8')).toBe('body');
  });

  it('writes as before once the folder is there', async () => {
    await fs.mkdir(storeBase, { recursive: true });
    await writeFileWithMtimeCheck(inStore('lore/a.md'), 'body');
    expect(await fs.readFile(path.join(storeBase, 'lore/a.md'), 'utf-8')).toBe('body');
  });
});
