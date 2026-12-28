/**
 * A closed file whose index entry went is remembered by its number on disk
 * (its inode), to know it again under another name. A disk gives the number of
 * a file that is gone to the next file it makes, so the number alone took a
 * new file with the same text for the closed one (#1169). A later time of
 * birth tells the two apart, on the disks where that time is the file's for
 * good: Linux, and a local kind of disk.
 *
 * No test can ask a disk for a given number, so the disk's answers are made up.
 */

import { promises as fs, type BigIntStats } from 'fs';
import { getRepositories } from '@/lib/repositories/factory';
import { isClosedFileRenamedOnHost, noteClosedInPlace, noteEntryGone } from '@/lib/mount-index/hard-link-names';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { createCache } from '@/lib/utils/cache';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const SHA = 'a'.repeat(64);
const OLD_PATH = '/stores/ledgers/ledger.md';
const NEW_FOLDER = '/stores/annex';
const NEW_PATH = `${NEW_FOLDER}/ledger-copy.txt`;

/** Nanoseconds on the disk's clock. */
const T = (seconds: number) => BigInt(seconds) * BigInt(1_000_000_000);

interface OnDisk { dev?: number; ino: number; born: bigint; changed: bigint }
const disk = new Map<string, OnDisk>();

const EXT4 = 0xef53;
const OVERLAYFS = 0x794c7630;
/** The kind of disk the new file is on; null when it cannot be asked. */
let kindOfDisk: number | null = EXT4;
const realPlatform = process.platform;
const onPlatform = (platform: string) => Object.defineProperty(process, 'platform', { value: platform, configurable: true });

const closedEntry = {
  id: 'link-1', mountPointId: 'ledgers', relativePath: 'ledger.md', sha256: SHA, source: 'filesystem',
  allowEmbed: true, allowCharacterRead: false, allowCharacterWrite: true,
} as unknown as DocMountFileLinkWithContent;

/** The closed file is seen at its path, and then its entry goes. */
async function closedFileGoes(file: OnDisk | null): Promise<void> {
  if (file) {
    disk.set(OLD_PATH, file);
    await noteClosedInPlace(closedEntry, OLD_PATH, Date.now());
    disk.delete(OLD_PATH);
  }
  noteEntryGone(closedEntry);
}

const isTakenForIt = (mountPointId = 'annex') =>
  isClosedFileRenamedOnHost({ mountPointId, relativePath: 'ledger-copy.txt', absolutePath: NEW_PATH, sha256: SHA });

/** A folder that had a file put in it after it was made: a disk that keeps the time of birth shows it. */
const FOLDER_WITH_KEPT_TIMES: OnDisk = { ino: 2, born: T(10), changed: T(500) };
/** One whose time of birth is its `ctime`: nothing says that the disk keeps one. */
const FOLDER_WITHOUT: OnDisk = { ino: 2, born: T(500), changed: T(500) };

beforeEach(() => {
  disk.clear();
  kindOfDisk = EXT4;
  onPlatform('linux');
  jest.spyOn(fs, 'statfs').mockImplementation((async () => {
    if (kindOfDisk === null) throw Object.assign(new Error('ENOSYS'), { code: 'ENOSYS' });
    return { type: BigInt(kindOfDisk) };
  }) as never);
  createCache('mount-index.closed-in-place').clear();
  createCache('mount-index.closed-entries-gone').clear();
  jest.spyOn(fs, 'stat').mockImplementation((async (target: unknown) => {
    const found = disk.get(String(target));
    if (!found) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return {
      dev: BigInt(found.dev ?? 1), ino: BigInt(found.ino), birthtimeNs: found.born, ctimeNs: found.changed,
      isFile: () => true,
    } as unknown as BigIntStats;
  }) as never);
  jest.mocked(getRepositories).mockReturnValue({
    docMountPoints: { findAll: jest.fn(async () => []) },
    docMountFileLinks: { findBySha256: jest.fn(async () => []) },
  } as never);
});

afterEach(() => {
  onPlatform(realPlatform);
  jest.restoreAllMocks();
});

describe('a new file that has the number of a closed file that went', () => {
  it('is the closed file when it was made at the same time: renamed by another program', async () => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    // A rename changes the `ctime` and nothing else.
    disk.set(NEW_PATH, { ino: 77, born: T(100), changed: T(400) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt()).toBe(true);
  });

  it('is a file of its own when it was made at another time, which differs from its ctime', async () => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    disk.set(NEW_PATH, { ino: 77, born: T(400), changed: T(401) });
    disk.set(NEW_FOLDER, FOLDER_WITHOUT);
    expect(await isTakenForIt()).toBe(false);
  });

  it('is a file of its own when its folder shows that the disk keeps the time of birth', async () => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    // Made and written in one tick of the disk's clock, as most new files are.
    disk.set(NEW_PATH, { ino: 77, born: T(400), changed: T(400) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt()).toBe(false);
  });

  it.each<[string, OnDisk | null]>([
    ['has a time of birth that is its ctime too', FOLDER_WITHOUT],
    ['is on another disk', { ...FOLDER_WITH_KEPT_TIMES, dev: 9 }],
    ['has no time of birth', { ino: 2, born: T(0), changed: T(500) }],
    ['cannot be looked at', null],
  ])('counts as the closed file when its time of birth may be a copy of the ctime and its folder %s', async (_what, folder) => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    // The closed file itself, renamed, on a disk that gives the `ctime` for the time of birth.
    disk.set(NEW_PATH, { ino: 77, born: T(400), changed: T(400) });
    if (folder) disk.set(NEW_FOLDER, folder);
    expect(await isTakenForIt()).toBe(true);
  });

  it('counts as the closed file when it was made earlier: macOS lowers the time when an older date is set', async () => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    disk.set(NEW_PATH, { ino: 77, born: T(50), changed: T(400) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt()).toBe(true);
  });

  it.each<[string, () => void]>([
    ['on macOS', () => onPlatform('darwin')],
    ['on Windows, where a renamed file takes the time of the name it replaces', () => onPlatform('win32')],
    ['on overlayfs, where the first rename of a lower-layer file gives it a new time', () => { kindOfDisk = OVERLAYFS; }],
    ['on a disk that cannot be asked what it is', () => { kindOfDisk = null; }],
  ])('counts as the closed file though it was made later, %s', async (_where, arrange) => {
    arrange();
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    disk.set(NEW_PATH, { ino: 77, born: T(400), changed: T(401) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt()).toBe(true);
  });

  it('counts as the closed file when the disk does not say when either was made', async () => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    disk.set(NEW_PATH, { ino: 77, born: T(0), changed: T(401) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt()).toBe(true);

    createCache('mount-index.closed-in-place').clear();
    createCache('mount-index.closed-entries-gone').clear();
    await closedFileGoes({ ino: 77, born: T(0), changed: T(100) });
    disk.set(NEW_PATH, { ino: 77, born: T(400), changed: T(401) });
    expect(await isTakenForIt()).toBe(true);
  });
});

describe('what the time of birth leaves as it was', () => {
  it('a file with another number is not the closed one, in another store', async () => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    disk.set(NEW_PATH, { ino: 78, born: T(100), changed: T(400) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt()).toBe(false);
  });

  it('a closed file that was never seen at its path may be any file', async () => {
    await closedFileGoes(null);
    disk.set(NEW_PATH, { ino: 78, born: T(400), changed: T(401) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt()).toBe(true);
  });

  it('a new file in the same store within the minute counts as the closed one, moved by a copy and a delete', async () => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    // Changed long after the closed one was last seen, on the disk's clock.
    const later = BigInt(Date.now() + 60_000) * BigInt(1_000_000);
    disk.set(NEW_PATH, { ino: 77, born: later, changed: later + BigInt(1) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt('ledgers')).toBe(true);
    expect(await isTakenForIt('annex')).toBe(false);
  });

  it('one of several closed files of the same text is enough', async () => {
    await closedFileGoes({ ino: 77, born: T(100), changed: T(100) });
    await closedFileGoes({ ino: 80, born: T(200), changed: T(200) });
    disk.set(NEW_PATH, { ino: 77, born: T(100), changed: T(400) });
    disk.set(NEW_FOLDER, FOLDER_WITH_KEPT_TIMES);
    expect(await isTakenForIt()).toBe(true);
  });
});
