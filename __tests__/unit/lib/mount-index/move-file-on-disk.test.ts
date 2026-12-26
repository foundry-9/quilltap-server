/**
 * `moveFileOnDisk`: a move that never replaces the file at its destination,
 * by a hard link where the disk has them and by a checked copy where it does
 * not. Runs on a real temporary folder; only a system call that has to fail is
 * mocked.
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { moveFileOnDisk } from '@/lib/mount-index/move-file-on-disk';

let dir: string;
const at = (name: string) => path.join(dir, name);
const read = (name: string) => fs.readFile(at(name), 'utf-8');
const names = async () => (await fs.readdir(dir)).sort();

function failWith(code: string) {
  return async () => {
    throw Object.assign(new Error(code), { code });
  };
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-move-on-disk-'));
});

afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('moveFileOnDisk', () => {
  it('moves a file to a free path; it is still the same file', async () => {
    await fs.writeFile(at('a.md'), 'body');
    const before = await fs.stat(at('a.md'));

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).resolves.toBe('renamed');

    expect(await names()).toEqual(['b.md']);
    const after = await fs.stat(at('b.md'));
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it('refuses a held path and changes nothing', async () => {
    await fs.writeFile(at('a.md'), 'mine');
    await fs.writeFile(at('b.md'), 'theirs');

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).resolves.toBe('destination-taken');

    expect(await read('a.md')).toBe('mine');
    expect(await read('b.md')).toBe('theirs');
  });

  it('reports a missing source as the system does', async () => {
    await expect(moveFileOnDisk(at('gone.md'), at('b.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await names()).toEqual([]);
  });

  describe.each(['EXDEV', 'EPERM', 'ENOTSUP', 'EISDIR'])('where a hard link fails with %s', (code) => {
    beforeEach(() => {
      jest.spyOn(fs, 'link').mockImplementation(failWith(code));
    });

    it('copies to a free path, keeps the modification time and removes the source', async () => {
      await fs.writeFile(at('a.md'), 'body');
      const written = new Date('2024-03-05T06:07:08.000Z');
      await fs.utimes(at('a.md'), written, written);

      await expect(moveFileOnDisk(at('a.md'), at('b.md'))).resolves.toBe('copied');

      expect(await names()).toEqual(['b.md']);
      expect(await read('b.md')).toBe('body');
      expect((await fs.stat(at('b.md'))).mtime).toEqual(written);
    });

    it('refuses a held path and changes nothing', async () => {
      await fs.writeFile(at('a.md'), 'mine');
      await fs.writeFile(at('b.md'), 'theirs');

      await expect(moveFileOnDisk(at('a.md'), at('b.md'))).resolves.toBe('destination-taken');

      expect(await read('a.md')).toBe('mine');
      expect(await read('b.md')).toBe('theirs');
    });
  });

  it('takes the copy back when the source changed while it was copied', async () => {
    await fs.writeFile(at('a.md'), 'first draft');
    jest.spyOn(fs, 'link').mockImplementation(failWith('EXDEV'));
    const realCopy = fs.copyFile.bind(fs);
    jest.spyOn(fs, 'copyFile').mockImplementation(async (from, to, mode) => {
      await realCopy(from, to, mode);
      await fs.writeFile(from, 'second draft');
    });

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).rejects.toMatchObject({ name: 'FileOpError', code: 'VERIFY_FAILED' });

    expect(await names()).toEqual(['a.md']);
    expect(await read('a.md')).toBe('second draft');
  });

  it.each([['a hard link', false], ['a copy', true]])(
    'undoes a move made by %s when the source cannot be removed',
    async (_how, noLinks) => {
      await fs.writeFile(at('a.md'), 'body');
      if (noLinks) jest.spyOn(fs, 'link').mockImplementation(failWith('EXDEV'));
      const realUnlink = fs.unlink.bind(fs);
      jest.spyOn(fs, 'unlink').mockImplementation(async (target) => {
        if (target === at('a.md')) return failWith('EACCES')();
        return realUnlink(target);
      });

      await expect(moveFileOnDisk(at('a.md'), at('b.md'))).rejects.toMatchObject({ code: 'EACCES' });

      expect(await names()).toEqual(['a.md']);
      expect(await read('a.md')).toBe('body');
    },
  );

  it('leaves a file at one destination when another move takes it first', async () => {
    await fs.writeFile(at('a.md'), 'body');
    const realLink = fs.link.bind(fs);
    jest.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      await realLink(from, to);
      await fs.rename(from, at('elsewhere.md'));
    });

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).rejects.toMatchObject({ code: 'ENOENT' });

    expect(await names()).toEqual(['elsewhere.md']);
  });

  /** Save a file the way many editors do: written beside the old one, then renamed over it. */
  async function saveOver(target: string, body: string) {
    await fs.writeFile(at('save.tmp'), body);
    await fs.rename(at('save.tmp'), target);
  }

  it('keeps a file saved over the source after the link was made, and takes the new name back', async () => {
    await fs.writeFile(at('a.md'), 'old');
    const realLink = fs.link.bind(fs);
    jest.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      await realLink(from, to);
      await saveOver(at('a.md'), 'new');
    });

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).rejects.toMatchObject({
      name: 'FileOpError', code: 'CONFLICT', message: expect.stringContaining('a.md was changed while it was being moved'),
    });

    expect(await names()).toEqual(['a.md']);
    expect(await read('a.md')).toBe('new');
  });

  it('moves a file saved over the source just before the link was made', async () => {
    await fs.writeFile(at('a.md'), 'old');
    const realLink = fs.link.bind(fs);
    jest.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      await saveOver(at('a.md'), 'new');
      await realLink(from, to);
    });

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).resolves.toBe('renamed');

    expect(await names()).toEqual(['b.md']);
    expect(await read('b.md')).toBe('new');
  });

  it('never removes a file saved over the destination after the link was made', async () => {
    await fs.writeFile(at('a.md'), 'mine');
    const realLink = fs.link.bind(fs);
    jest.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      await realLink(from, to);
      await saveOver(at('b.md'), 'theirs');
    });

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).rejects.toMatchObject({
      code: 'CONFLICT', message: expect.stringContaining('Another file was saved at the destination while a.md was being moved'),
    });

    expect(await read('a.md')).toBe('mine');
    expect(await read('b.md')).toBe('theirs');
  });

  it.each(['copyFile', 'utimes'] as const)('keeps both files when another is saved over the copy after %s', async (step) => {
    await fs.writeFile(at('a.md'), 'mine');
    jest.spyOn(fs, 'link').mockImplementation(failWith('EXDEV'));
    // The copy is known by its inode, taken just after `copyFile`; the reads that check it come next.
    if (step === 'copyFile') {
      const realRead = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<never>;
      jest.spyOn(fs, 'readFile').mockImplementationOnce(async (...args: unknown[]) => {
        await saveOver(at('b.md'), 'theirs');
        return realRead(...args);
      });
    } else {
      const realUtimes = fs.utimes.bind(fs);
      jest.spyOn(fs, 'utimes').mockImplementation(async (target, atime, mtime) => {
        await realUtimes(target, atime, mtime);
        await saveOver(at('b.md'), 'theirs');
      });
    }

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).rejects.toMatchObject({
      code: 'CONFLICT', message: expect.stringContaining('Another file was saved at the destination'),
    });

    expect(await read('a.md')).toBe('mine');
    expect(await read('b.md')).toBe('theirs');
  });

  it.each([
    ['written to in place', (body: string) => fs.writeFile(at('a.md'), body)],
    ['replaced by a rename', (body: string) => saveOver(at('a.md'), body)],
  ])('keeps a source %s after the copy was checked, and takes the copy back', async (_how, save) => {
    await fs.writeFile(at('a.md'), 'old');
    jest.spyOn(fs, 'link').mockImplementation(failWith('EXDEV'));
    const realUtimes = fs.utimes.bind(fs);
    jest.spyOn(fs, 'utimes').mockImplementation(async (target, atime, mtime) => {
      await realUtimes(target, atime, mtime);
      await save('newer');
    });

    await expect(moveFileOnDisk(at('a.md'), at('b.md'))).rejects.toMatchObject({ name: 'FileOpError', code: 'CONFLICT' });

    expect(await names()).toEqual(['a.md']);
    expect(await read('a.md')).toBe('newer');
  });

  it('renames by letter case only', async () => {
    await fs.writeFile(at('notes.md'), 'body');

    await expect(moveFileOnDisk(at('notes.md'), at('Notes.md'))).resolves.toBe('renamed');

    expect(await names()).toEqual(['Notes.md']);
    expect(await read('Notes.md')).toBe('body');
  });

  it('respells an accented name stored in its decomposed form', async () => {
    await fs.writeFile(at('cafe\u0301.md'), 'body');

    await expect(moveFileOnDisk(at('cafe\u0301.md'), at('Caf\u00e9.md'))).resolves.toBe('renamed');

    expect(await names()).toEqual(['Caf\u00e9.md']);
  });

  it('renames by letter case only a file that has another hard link', async () => {
    await fs.writeFile(at('notes.md'), 'body');
    await fs.link(at('notes.md'), at('twin.md'));

    await expect(moveFileOnDisk(at('notes.md'), at('Notes.md'))).resolves.toBe('renamed');

    expect(await names()).toEqual(['Notes.md', 'twin.md']);
  });

  it('refuses a name that differs in case and is a second entry', async () => {
    await fs.writeFile(at('notes.md'), 'body');
    const twoEntries = await fs.link(at('notes.md'), at('Notes.md')).then(() => true, () => false);
    if (!twoEntries) {
      // A case-insensitive disk cannot hold the pair: have it list one.
      await fs.link(at('notes.md'), at('twin.md'));
      jest.spyOn(fs, 'readdir').mockResolvedValue(['Notes.md', 'notes.md'] as never);
    }

    await expect(moveFileOnDisk(at('notes.md'), at('Notes.md'))).resolves.toBe('destination-taken');
    expect(await read('notes.md')).toBe('body');
  });

  const canLinkSymbolically = process.platform !== 'win32';
  (canLinkSymbolically ? describe : describe.skip)('a symbolic link', () => {
    beforeEach(async () => {
      await fs.writeFile(at('target.md'), 'body');
      await fs.symlink('target.md', at('a.md'));
    });

    it('is moved as a link; what it leads to is untouched', async () => {
      await expect(moveFileOnDisk(at('a.md'), at('b.md'))).resolves.toBe('renamed');

      expect(await names()).toEqual(['b.md', 'target.md']);
      expect(await fs.readlink(at('b.md'))).toBe('target.md');
      expect((await fs.stat(at('target.md'))).nlink).toBe(1);
    });

    it('goes up from where a linked folder is when the file it leads to is not there either', async () => {
      await fs.mkdir(at('far/off'), { recursive: true });
      await fs.mkdir(at('sub'));
      await fs.symlink('far/off', at('near'));
      await fs.symlink('near/../gone/beacon.md', at('broken.md'));

      expect(await moveFileOnDisk(at('broken.md'), at('sub/broken.md'))).toBe('renamed');

      expect(await fs.readlink(at('sub/broken.md'))).toBe('../far/gone/beacon.md');
    });

    it('is rewritten in another folder to lead to the same file, a `..` after a linked folder included', async () => {
      await fs.mkdir(at('far/off'), { recursive: true });
      await fs.symlink('far/off', at('near'));
      await fs.writeFile(at('far/beacon.md'), 'beacon');
      await fs.symlink('near/../beacon.md', at('c.md'));
      expect(await read('c.md')).toBe('beacon');

      await expect(moveFileOnDisk(at('a.md'), at('far/off/b.md'), { within: at('.') })).resolves.toBe('renamed');
      await expect(moveFileOnDisk(at('c.md'), at('far/off/c.md'))).resolves.toBe('renamed');

      expect(await fs.readlink(at('far/off/b.md'))).toBe(path.join('..', '..', 'target.md'));
      expect(await fs.readlink(at('far/off/c.md'))).toBe(path.join('..', 'beacon.md'));
      expect(await read('far/off/c.md')).toBe('beacon');
    });

    it('is refused a store that does not hold what it leads to', async () => {
      await fs.mkdir(at('store'));

      await expect(moveFileOnDisk(at('a.md'), at('store/a.md'), { within: at('store') }))
        .rejects.toMatchObject({ name: 'FileOpError', code: 'UNSUPPORTED' });

      expect(await fs.readdir(at('store'))).toEqual([]);
      expect(await fs.readlink(at('a.md'))).toBe('target.md');
    });

    it('is taken back when a file was saved over the link meanwhile', async () => {
      const realSymlink = fs.symlink.bind(fs);
      jest.spyOn(fs, 'symlink').mockImplementation(async (target, to) => {
        await realSymlink(target, to);
        await saveOver(at('a.md'), 'new');
      });

      await expect(moveFileOnDisk(at('a.md'), at('b.md'))).rejects.toMatchObject({ code: 'CONFLICT' });

      expect(await names()).toEqual(['a.md', 'target.md']);
      expect(await read('a.md')).toBe('new');
    });

    it('does not replace a held path', async () => {
      await fs.writeFile(at('b.md'), 'theirs');

      await expect(moveFileOnDisk(at('a.md'), at('b.md'))).resolves.toBe('destination-taken');

      expect(await read('b.md')).toBe('theirs');
      expect(await fs.readlink(at('a.md'))).toBe('target.md');
    });
  });
});
