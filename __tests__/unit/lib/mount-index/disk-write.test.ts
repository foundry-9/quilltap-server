/**
 * A write over a file in a folder store leaves the old text or the new, whole
 * (refactor 5.1, S8.P12, L162): `lib/mount-index/disk-write.ts`. The files, the
 * links and the permissions are real; a full disk is `fillDiskAt`, which lets half
 * of the text land first.
 */
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { writeOverFile } from '@/lib/mount-index/disk-write';
import { afterSync, fillDiskAt } from '../../../helpers/failing-writes';

const OLD = 'The old text of the chapter, which nobody has a copy of.';
const NEW = 'The new text of the chapter, a good deal longer than the old one was, so that half of it covers most of that.';

const posix = process.platform === 'win32' ? it.skip : it;
// Root may write anywhere, whatever the folder's permissions say.
const withDeniedFolder = process.platform !== 'win32' && process.getuid?.() !== 0 ? it : it.skip;

let dir: string;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const at = (name: string) => path.join(dir, name);
const read = (name: string) => fs.readFile(at(name), 'utf-8');
const modeOf = async (name: string) => (await fs.stat(at(name))).mode & 0o7777;
const lockFolder = () => fs.chmod(dir, 0o555);

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qt-disk-write-')));
  await fs.writeFile(at('notes.md'), OLD);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await fs.chmod(dir, 0o755);
  await fs.rm(dir, { recursive: true, force: true });
});

describe('a save that fails partway leaves the old text', () => {
  it('of a file with one name', async () => {
    await fillDiskAt(NEW);
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await read('notes.md')).toBe(OLD);
    expect(await fs.readdir(dir)).toEqual(['notes.md']);
  });

  posix('of a file with two names, under both, and its time', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    const before = await fs.stat(at('notes.md'));
    await fillDiskAt(NEW);
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect([await read('notes.md'), await read('twin.md')]).toEqual([OLD, OLD]);
    const after = await fs.stat(at('twin.md'));
    expect(after).toMatchObject({ ino: before.ino, nlink: 2 });
    // The editor that tries again is not told that somebody else has saved.
    expect(after.mtime.getTime()).toBe(before.mtime.getTime());
    expect((await fs.readdir(dir)).sort()).toEqual(['notes.md', 'twin.md']);
  });

  posix('of a file named through a symbolic link', async () => {
    await fs.symlink('notes.md', at('link.md'));
    await fillDiskAt(NEW);
    await expect(writeOverFile(at('link.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await read('notes.md')).toBe(OLD);
    expect(await fs.readlink(at('link.md'))).toBe('notes.md');
  });

  withDeniedFolder('in a folder that takes no new files', async () => {
    await lockFolder();
    await fillDiskAt(NEW);
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await read('notes.md')).toBe(OLD);
  });

  withDeniedFolder('of a file with two names in a folder that takes no new files', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    await lockFolder();
    await fillDiskAt(NEW);
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect([await read('notes.md'), await read('twin.md')]).toEqual([OLD, OLD]);
  });

  posix('when what landed is not what was written', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    await expect(writeOverFile(at('notes.md'), NEW, { expectSha256: 'the hash of something else' }))
      .rejects.toMatchObject({ name: 'AtomicWriteChecksumError' });
    expect(await read('twin.md')).toBe(OLD);
  });

  it('and nothing at all where there was no file', async () => {
    await fillDiskAt(NEW);
    await expect(writeOverFile(at('fresh.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    await expect(writeOverFile(at('fresh.md'), NEW, { createOnly: true })).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await fs.readdir(dir)).toEqual(['notes.md']);
  });
});

describe('a save that lands', () => {
  posix.each([['one name', false], ['two names', true]])('says the time the file has, with %s', async (_names, linked) => {
    if (linked) await fs.link(at('notes.md'), at('twin.md'));
    expect((await writeOverFile(at('notes.md'), NEW)).mtime).toBe((await fs.stat(at('notes.md'))).mtime.getTime());
    expect((await writeOverFile(at('fresh.md'), NEW, { createOnly: true })).mtime).toBe((await fs.stat(at('fresh.md'))).mtime.getTime());
  });

  posix('is under both names of a hard-linked file, which stay one file', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    const { ino } = await fs.stat(at('notes.md'));
    expect(await writeOverFile(at('notes.md'), NEW)).toMatchObject({ inPlace: true });
    expect([await read('notes.md'), await read('twin.md')]).toEqual([NEW, NEW]);
    expect(await fs.stat(at('twin.md'))).toMatchObject({ ino, nlink: 2 });
    // A shorter one leaves nothing of the longer one behind it.
    await writeOverFile(at('twin.md'), 'Short.');
    expect(await read('notes.md')).toBe('Short.');
    await writeOverFile(at('twin.md'), '');
    expect(await read('notes.md')).toBe('');
    expect((await fs.readdir(dir)).sort()).toEqual(['notes.md', 'twin.md']);
  });

  posix('goes through a symbolic link, which stays one', async () => {
    await fs.mkdir(at('real'));
    await fs.rename(at('notes.md'), at('real/notes.md'));
    await fs.symlink('real/notes.md', at('link.md'));
    await writeOverFile(at('link.md'), NEW);
    expect(await read('real/notes.md')).toBe(NEW);
    expect(await fs.readlink(at('link.md'))).toBe('real/notes.md');
    expect(await fs.readdir(at('real'))).toEqual(['notes.md']);
  });

  posix('makes the file a broken symbolic link leads to', async () => {
    await fs.symlink('later.md', at('link.md'));
    await writeOverFile(at('link.md'), NEW);
    expect(await read('later.md')).toBe(NEW);
    expect(await fs.readlink(at('link.md'))).toBe('later.md');
  });

  posix('takes the place of the link itself when it is told to act on the entry', async () => {
    await fs.symlink('notes.md', at('link.md'));
    await writeOverFile(at('link.md'), NEW, { onEntry: true });
    expect((await fs.lstat(at('link.md'))).isSymbolicLink()).toBe(false);
    expect([await read('link.md'), await read('notes.md')]).toEqual([NEW, OLD]);
  });

  posix.each([0o600, 0o640, 0o664])('keeps the permission bits %o', async (mode) => {
    await fs.chmod(at('notes.md'), mode);
    const { uid, gid } = await fs.stat(at('notes.md'));
    await writeOverFile(at('notes.md'), NEW);
    expect(await modeOf('notes.md')).toBe(mode);
    expect(await fs.stat(at('notes.md'))).toMatchObject({ uid, gid });
  });

  withDeniedFolder('is written in place in a folder that takes no new files', async () => {
    await lockFolder();
    expect(await writeOverFile(at('notes.md'), NEW)).toMatchObject({ inPlace: true });
    expect(await read('notes.md')).toBe(NEW);
  });

  posix('is written in place where the file\'s owner cannot be given to a new one', async () => {
    const probe = await fs.open(at('notes.md'), 'r');
    jest.spyOn(Object.getPrototypeOf(probe), 'chown').mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted, fchown'), { code: 'EPERM' }));
    await probe.close();
    const { ino } = await fs.stat(at('notes.md'));
    expect(await writeOverFile(at('notes.md'), NEW)).toMatchObject({ inPlace: true });
    expect((await fs.stat(at('notes.md'))).ino).toBe(ino);
    expect(await read('notes.md')).toBe(NEW);
    expect(await fs.readdir(dir)).toEqual(['notes.md']);
  });

  it('works for a name with no room for a longer one beside it', async () => {
    const long = `${'n'.repeat(248)}.md`;
    await writeOverFile(at(long), OLD);
    await writeOverFile(at(long), NEW);
    expect(await read(long)).toBe(NEW);
    expect((await fs.readdir(dir)).sort()).toEqual([long, 'notes.md'].sort());
  });

  (process.platform === 'darwin' ? it : it.skip)('keeps the day the file was made, and has the time of the save', async () => {
    const made = new Date('2019-03-04T05:06:07.000Z');
    await fs.utimes(at('notes.md'), made, made);
    const before = Date.now();
    await writeOverFile(at('notes.md'), NEW);
    const { birthtime, mtime } = await fs.stat(at('notes.md'));
    expect(birthtime).toEqual(made);
    expect(mtime.getTime()).toBeGreaterThanOrEqual(before - 1);
  });

  it('is read whole or not yet, never in part', async () => {
    const [first, second] = ['a', 'b'].map((letter) => letter.repeat(4 * 1024 * 1024));
    await writeOverFile(at('notes.md'), first);
    let saving = true;
    const seen = new Set<string>();
    const reader = (async () => {
      while (saving) {
        const found = await read('notes.md');
        seen.add(found === first ? 'first' : found === second ? 'second' : `a part: ${found.length} characters`);
      }
    })();
    for (let round = 0; round < 6; round++) await writeOverFile(at('notes.md'), round % 2 ? first : second);
    saving = false;
    await reader;
    expect([...seen].filter((one) => one.startsWith('a part'))).toEqual([]);
    expect(seen.size).toBeGreaterThan(0);
  });
});

describe('what refuses a save', () => {
  it('a file at a path that is only to be created', async () => {
    await expect(writeOverFile(at('notes.md'), NEW, { createOnly: true })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await read('notes.md')).toBe(OLD);
  });

  withDeniedFolder('a file that may not be written, though its folder would take a new one', async () => {
    await fs.chmod(at('notes.md'), 0o444);
    const error = await writeOverFile(at('notes.md'), NEW).catch((err: Error) => err);
    expect(error).toMatchObject({ name: 'FileOpError', code: 'UNSUPPORTED', message: expect.stringContaining('read-only') });
    expect((error as Error).message).not.toContain(dir);
    expect(await read('notes.md')).toBe(OLD);
  });

  withDeniedFolder('a read-only file that is to be replaced and has a hard link, which that would split', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    await fs.chmod(at('notes.md'), 0o444);
    const error = await writeOverFile(at('notes.md'), NEW, { onEntry: true }).catch((err: Error) => err);
    expect(error).toMatchObject({ name: 'FileOpError', code: 'UNSUPPORTED', message: expect.stringMatching(/read-only.*hard links/) });
    expect((error as Error).message).not.toContain(dir);
    expect([await read('notes.md'), await read('twin.md')]).toEqual([OLD, OLD]);
    expect((await fs.readdir(dir)).sort()).toEqual(['notes.md', 'twin.md']);
  });

  withDeniedFolder('a read-only file whose owner cannot be given to a new one', async () => {
    await fs.chmod(at('notes.md'), 0o444);
    const probe = await fs.open(at('notes.md'), 'r');
    jest.spyOn(Object.getPrototypeOf(probe), 'chown').mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted, fchown'), { code: 'EPERM' }));
    await probe.close();
    const error = await writeOverFile(at('notes.md'), NEW, { onEntry: true }).catch((err: Error) => err);
    expect(error).toMatchObject({ name: 'FileOpError', code: 'UNSUPPORTED' });
    expect((error as Error).message).not.toContain(dir);
    expect(await read('notes.md')).toBe(OLD);
  });

  withDeniedFolder('but not a forced write of a read-only file with one name', async () => {
    await fs.chmod(at('notes.md'), 0o444);
    await writeOverFile(at('notes.md'), NEW, { onEntry: true });
    expect(await read('notes.md')).toBe(NEW);
    expect(await modeOf('notes.md')).toBe(0o444);
  });

  posix('what the caller says of the other names, asked only when there are some', async () => {
    const beforeOtherNames = jest.fn(async () => { throw new Error('the other store is switched off'); });
    await writeOverFile(at('notes.md'), NEW, { beforeOtherNames });
    expect(beforeOtherNames).not.toHaveBeenCalled();
    await fs.link(at('notes.md'), at('twin.md'));
    await expect(writeOverFile(at('notes.md'), OLD, { beforeOtherNames })).rejects.toThrow('switched off');
    expect(await read('twin.md')).toBe(NEW);
    expect((await fs.readdir(dir)).sort()).toEqual(['notes.md', 'twin.md']);
  });

  posix.each([['one name', false], ['two names', true]])('the caller\'s last look, for a file with %s', async (_names, linked) => {
    if (linked) await fs.link(at('notes.md'), at('twin.md'));
    const check = jest.fn(async () => { throw new Error('somebody else has saved it'); });
    await expect(writeOverFile(at('notes.md'), NEW, { check })).rejects.toThrow('somebody else has saved it');
    expect(check).toHaveBeenCalledTimes(1);
    expect(await read('notes.md')).toBe(OLD);
    expect((await fs.readdir(dir)).filter((name) => name.startsWith('.'))).toEqual([]);
  });
});

(process.platform === 'win32' ? describe.skip : describe)('the safety copy of a file with several names', () => {
  beforeEach(() => fs.link(at('notes.md'), at('twin.md')));
  const copies = async () => (await fs.readdir(dir)).filter((name) => /^\.notes\.md\.[0-9a-f-]{36}\.qtkeep$/.test(name));

  it('is there with the old text while the new one is written, so that a crash leaves it', async () => {
    let during: string[] = [];
    await fillDiskAt(NEW, async () => { during = await Promise.all((await copies()).map(read)); });
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(during).toEqual([OLD]);
    expect(await copies()).toEqual([]);
  });

  it('that cannot be made stops the save before anything is touched', async () => {
    const probe = await fs.open(at('notes.md'), 'r');
    const handles = Object.getPrototypeOf(probe);
    await probe.close();
    const realWrite = handles.write;
    jest.spyOn(handles, 'write').mockImplementation(async function (this: unknown, data: unknown) {
      await realWrite.call(this, data, 0, 5, 0);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    });
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect([await read('notes.md'), await read('twin.md')]).toEqual([OLD, OLD]);
    expect(await copies()).toEqual([]);
  });

  it('stays, and is named, when the old text cannot be put back', async () => {
    // The disk goes away under the save: nothing more can be written.
    const probe = await fs.open(at('notes.md'), 'r');
    const handles = Object.getPrototypeOf(probe);
    await probe.close();
    await fillDiskAt(NEW, async () => {
      jest.spyOn(handles, 'write').mockRejectedValue(Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' }));
    });
    const error = await writeOverFile(at('notes.md'), NEW).catch((err: Error) => err);
    const [kept] = await copies();
    expect(error).toMatchObject({ name: 'OldTextNotPutBackError', code: 'VERIFY_FAILED' });
    expect((error as Error).message).toContain(kept);
    expect((error as Error).message).not.toContain(dir);
    expect(await read(kept)).toBe(OLD);
  });

  it('has room of its own: it is never a clone that shares the file\'s', async () => {
    const copy = jest.spyOn(fs, 'copyFile');
    await writeOverFile(at('notes.md'), NEW);
    expect(copy).not.toHaveBeenCalled();
    expect(await read('twin.md')).toBe(NEW);
  });

  it('is as private as the file', async () => {
    await fs.chmod(at('notes.md'), 0o600);
    let mode: number | undefined;
    await fillDiskAt(NEW, async () => { mode = await modeOf((await copies())[0]); });
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(mode).toBe(0o600);
  });

  it('is not made for a file that has one name', async () => {
    await fs.unlink(at('twin.md'));
    const copy = jest.spyOn(fs, 'copyFile');
    expect(await writeOverFile(at('notes.md'), NEW)).toMatchObject({ inPlace: false });
    expect(copy).not.toHaveBeenCalled();
  });
});

(process.platform === 'win32' ? describe.skip : describe)('two at once', () => {
  it('a file that is given a second name during the save keeps both', async () => {
    let looks = 0;
    const check = async () => { if (looks++ === 0) await fs.link(at('notes.md'), at('twin.md')); };
    expect(await writeOverFile(at('notes.md'), NEW, { check })).toMatchObject({ inPlace: true });
    expect([await read('notes.md'), await read('twin.md')]).toEqual([NEW, NEW]);
    expect((await fs.stat(at('twin.md'))).nlink).toBe(2);
  });

  it('saves through two names of one file do not mix', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    const texts = ['a', 'b', 'c', 'd'].map((letter, index) => letter.repeat((index + 1) * 700_000));
    await Promise.all(texts.map((text, index) => writeOverFile(at(index % 2 ? 'notes.md' : 'twin.md'), text)));
    expect(texts).toContain(await read('notes.md'));
    expect((await fs.readdir(dir)).sort()).toEqual(['notes.md', 'twin.md']);
  });
});

/**
 * Another program saves the same file while it is written in place. Its text is
 * never written over, and the old text stays in the safety copy.
 */
(process.platform === 'win32' ? describe.skip : describe)('another program saves during a write in place', () => {
  const THEIRS = 'What the other program saved.';
  const isNewThere = async () => (await read('notes.md').catch(() => '')) === NEW;
  const keptTexts = async () => Promise.all((await fs.readdir(dir)).filter((name) => name.endsWith('.qtkeep')).map(read));
  const saveInPlace = () => fs.writeFile(at('notes.md'), THEIRS);
  const saveByRename = async () => {
    await fs.writeFile(at('theirs.tmp'), THEIRS);
    await fs.rename(at('theirs.tmp'), at('notes.md'));
  };

  it.each([['with a hash to check', true], ['without one', false]])('into the file, before it was read back: theirs stays (%s)', async (_how, checked) => {
    await fs.link(at('notes.md'), at('twin.md'));
    await afterSync(isNewThere, saveInPlace);
    const error = await writeOverFile(at('notes.md'), NEW, { expectSha256: checked ? sha256(NEW) : undefined }).catch((err: Error) => err);
    expect([await read('notes.md'), await read('twin.md')]).toEqual([THEIRS, THEIRS]);
    expect(await keptTexts()).toEqual([OLD]);
    expect(error).toMatchObject({ name: 'SavedMeanwhileError', code: 'CONFLICT', message: expect.stringContaining('.qtkeep') });
    expect((error as Error).message).not.toContain(dir);
  });

  it.each<[string, () => Promise<void>, string | null]>([
    ['by a rename', saveByRename, THEIRS],
    ['that deletes the name', () => fs.unlink(at('notes.md')), null],
    ['that moves the file away', () => fs.rename(at('notes.md'), at('moved.md')), null],
  ])('%s, before the file was read back: the save is no success, and the old text stays in the copy', async (_how, act, there) => {
    await fs.link(at('notes.md'), at('twin.md'));
    await afterSync(isNewThere, act);
    const error = await writeOverFile(at('notes.md'), NEW, { expectSha256: sha256(NEW) }).catch((err: Error) => err);
    expect(await read('notes.md').catch(() => null)).toBe(there);
    expect(await read('twin.md')).toBe(NEW);
    expect(await keptTexts()).toEqual([OLD]);
    expect(error).toMatchObject({ name: 'ReplacedMeanwhileError', code: 'CONFLICT', message: expect.stringContaining('.qtkeep') });
    expect((error as Error).message).not.toContain(dir);
  });

  /** Runs `act` once, right after the `nth` write of `text` through an open file. */
  const afterWriteOf = async (method: 'write' | 'writeFile', text: string, nth: number, act: () => Promise<void>) => {
    const probe = await fs.open(at('notes.md'), 'r');
    const handles = Object.getPrototypeOf(probe);
    await probe.close();
    const real = handles[method];
    let seen = 0;
    jest.spyOn(handles, method).mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const result = await real.apply(this, args);
      if (String(args[0]) === text && ++seen === nth) await act();
      return result;
    });
  };
  const LONGER = 'What the other program saved, and it had a great deal more to say. '.repeat(4);

  it('a longer text, before the end of the old one is cut off: it is not cut', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    await afterWriteOf('writeFile', 'Short.', 1, () => fs.writeFile(at('notes.md'), LONGER));
    await expect(writeOverFile(at('notes.md'), 'Short.')).rejects.toMatchObject({ name: 'SavedMeanwhileError' });
    expect(await read('twin.md')).toBe(LONGER);
    expect(await keptTexts()).toEqual([OLD]);
  });

  it('a longer text, while the old one is put back: it is not cut', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    const long = NEW.repeat(3);
    await fillDiskAt(long);
    // The first is the safety copy's.
    await afterWriteOf('write', OLD, 2, () => fs.writeFile(at('notes.md'), LONGER));
    await expect(writeOverFile(at('notes.md'), long)).rejects.toMatchObject({ name: 'SavedMeanwhileError' });
    expect(await read('twin.md')).toBe(LONGER);
    expect(await keptTexts()).toEqual([OLD]);
  });

  it('by a rename, right after ours: the time that is given back is of our text, not of theirs', async () => {
    const realRename = fs.rename.bind(fs);
    const theirTime = new Date(Date.now() + 60_000);
    jest.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
      await realRename(from, to);
      await fs.writeFile(at('theirs.tmp'), THEIRS);
      await fs.utimes(at('theirs.tmp'), theirTime, theirTime);
      await realRename(at('theirs.tmp'), to);
    });
    const { mtime } = await writeOverFile(at('notes.md'), NEW);
    expect(await read('notes.md')).toBe(THEIRS);
    expect(Math.abs(mtime - Date.now())).toBeLessThan(30_000);
  });

  it('by a rename, during a write that fails: theirs has the name, the other has the old text', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    await fillDiskAt(NEW, saveByRename);
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect([await read('notes.md'), await read('twin.md')]).toEqual([THEIRS, OLD]);
    expect(await keptTexts()).toEqual([]);
  });

  it('into the file, during a write that fails: theirs stays', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    await fillDiskAt(NEW, saveInPlace);
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ name: 'SavedMeanwhileError' });
    expect(await read('twin.md')).toBe(THEIRS);
    expect(await keptTexts()).toEqual([OLD]);
  });

  it('that moves the file away: the old text goes back into it, and nothing is made at the old path', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    await fillDiskAt(NEW, () => fs.rename(at('notes.md'), at('moved.md')));
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect((await fs.readdir(dir)).sort()).toEqual(['moved.md', 'twin.md']);
    expect([await read('moved.md'), await read('twin.md')]).toEqual([OLD, OLD]);
  });

  withDeniedFolder.each([
    ['before it was read back', () => afterSync(isNewThere, saveInPlace)],
    ['during a write that fails', () => fillDiskAt(NEW, saveInPlace)],
  ])('into a file whose folder takes no new files, %s: theirs stays, and the error says there is no copy', async (_when, arrange) => {
    await lockFolder();
    await arrange();
    const error = await writeOverFile(at('notes.md'), NEW).catch((err: Error) => err);
    expect(await read('notes.md')).toBe(THEIRS);
    expect(error).toMatchObject({ name: 'SavedMeanwhileError', message: expect.stringContaining('there is no copy') });
  });

  it('while the safety copy is made: the write starts again from what they saved', async () => {
    await fs.link(at('notes.md'), at('twin.md'));
    const isCopyMade = async () => (await fs.readdir(dir)).some((name) => name.endsWith('.qtkeep'));
    await afterSync(isCopyMade, saveInPlace);
    const during: string[][] = [];
    await fillDiskAt(NEW, async () => { during.push(await keptTexts()); });
    await expect(writeOverFile(at('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(during).toEqual([[THEIRS]]);
    expect(await read('twin.md')).toBe(THEIRS);
  });
});

it('first saves of a file with a very long name do not trip over each other', async () => {
  for (let round = 0; round < 8; round++) {
    const long = `${round}${'n'.repeat(239)}.md`;
    const texts = ['a', 'b', 'c'].map((letter) => letter.repeat(300_000));
    await Promise.all(texts.map((text) => writeOverFile(at(long), text)));
    expect(texts.includes(await read(long))).toBe(true);
  }
  expect((await fs.readdir(dir)).filter((name) => name.startsWith('.'))).toEqual([]);
});
