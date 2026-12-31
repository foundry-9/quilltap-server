/**
 * The document-store watcher's domain on the shared recursive watcher core.
 * What the core itself does (debounce, ignore, lstat dispatch, symlinks, the
 * cloud guard, polling and its fallback) is pinned once, in
 * lib/files/__tests__/recursive-watcher.test.ts; these tests pin what a
 * store does with each event: index, drop, sweep a departed folder, walk an
 * arrived one, announce it, and stop on detach.
 */

jest.mock('@/lib/logging/create-logger', () => {
  const make = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(make), createLogger: jest.fn(make) };
});

jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  watch: jest.fn(),
}));

jest.mock('fs/promises', () => {
  const lstat = jest.fn();
  const fns = { access: jest.fn(), lstat, stat: jest.fn() };
  // The store watcher reads the default export; the core imports lstat by name.
  return { __esModule: true, default: fns, ...fns };
});

jest.mock('@/lib/mount-index/scanner', () => {
  const actual = jest.requireActual('@/lib/mount-index/scanner');
  return {
    detectFileType: actual.detectFileType,
    isListedOnDiskNow: jest.fn(),
    keepRenamedFilesClosed: jest.fn(),
    staysClosedUnindexed: jest.fn(),
    matchesPattern: actual.matchesPattern,
    processMountFile: jest.fn(),
    removeMountFile: jest.fn(),
    updateMountPointTotals: jest.fn(),
    walkDirectory: jest.fn(),
  };
});

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(0),
}));

jest.mock('@/lib/mount-index/link-groups', () => ({
  reindexLinkGroupSiblings: jest.fn().mockResolvedValue(0),
}));

jest.mock('@/lib/mount-index/db-store-events', () => ({
  onDocumentWritten: jest.fn(),
  onDocumentDeleted: jest.fn(),
  onDocumentMoved: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/mount-index/realtime', () => ({
  publishMountChange: jest.fn(),
}));

import {
  attachMountPoint,
  detachMountPoint,
  refreshMountPoint,
  stopMountWatchers,
  WatcherStillWorkingError,
} from '@/lib/mount-index/watcher';
import { watch } from 'fs';
import fs from 'fs/promises';
import {
  isListedOnDiskNow,
  keepRenamedFilesClosed,
  processMountFile,
  removeMountFile,
  staysClosedUnindexed,
  updateMountPointTotals,
  walkDirectory,
} from '@/lib/mount-index/scanner';
import { reindexLinkGroupSiblings } from '@/lib/mount-index/link-groups';
import { getRepositories } from '@/lib/repositories/factory';
import { publishMountChange } from '@/lib/mount-index/realtime';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { operationsOpenSince } from '@/lib/process/open-operations';
import { readError } from '../../../__tests__/helpers/sqlite-fault';

const mockWatch = watch as unknown as jest.Mock;
const mockLstat = fs.lstat as jest.Mock;
const mockAccess = fs.access as jest.Mock;
const mockStat = fs.stat as jest.Mock;
const mockProcess = processMountFile as jest.Mock;
const mockRemove = removeMountFile as jest.Mock;
const mockTotals = jest.mocked(updateMountPointTotals);
const mockWalk = walkDirectory as jest.Mock;
const mockKeep = keepRenamedFilesClosed as jest.Mock;
const mockListed = isListedOnDiskNow as jest.Mock;
const mockStaysClosed = staysClosedUnindexed as jest.Mock;
const entryOf = (relativePath: string) => ({ id: `entry of ${relativePath}`, relativePath, source: 'filesystem' });
const mockGetRepositories = getRepositories as jest.Mock;
const mockPublish = publishMountChange as jest.Mock;

const BASE = '/Users/me/Documents';
let nextId = 0;
/** The store rows, as they are when the watcher asks. */
const rows = new Map<string, DocMountPoint>();
const docMountPoints = { findById: jest.fn(async (id: string) => rows.get(id) ?? null) };

function makeMountPoint(overrides: Partial<DocMountPoint> = {}): DocMountPoint {
  nextId++;
  const row = {
    id: `mp-${nextId}`,
    name: 'Documents',
    basePath: BASE,
    mountType: 'filesystem',
    includePatterns: [],
    excludePatterns: ['.git'],
    enabled: true,
    ...overrides,
  } as unknown as DocMountPoint;
  rows.set(row.id, row);
  return row;
}

type Listener = (eventType: 'rename' | 'change', filename: string | null) => void;

function fakeFsWatcher() {
  return { on: jest.fn().mockReturnThis(), close: jest.fn() };
}

/** Attach a store and return the fs.watch listener it registered. */
async function attach(mp: DocMountPoint): Promise<Listener> {
  await attachMountPoint(mp.id);
  const call = mockWatch.mock.calls.at(-1);
  return call[2] as Listener;
}

const fileStat = { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
const dirStat = { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true };
const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

let attached: string[] = [];

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  delete process.env.QUILLTAP_WATCHER_POLLING;
  mockAccess.mockResolvedValue(undefined);
  mockStat.mockResolvedValue(dirStat); // the store's folder is there
  mockWatch.mockImplementation(() => fakeFsWatcher());
  mockProcess.mockResolvedValue({ status: 'unchanged' });
  mockRemove.mockResolvedValue(false);
  mockKeep.mockResolvedValue(new Set());
  mockListed.mockResolvedValue(false);
  mockStaysClosed.mockResolvedValue(false);
  mockGetRepositories.mockReturnValue({
    docMountPoints,
    docMountFileLinks: { findByMountPointAndPath: jest.fn(async (_id: string, relativePath: string) => entryOf(relativePath)) },
    docMountFiles: { findByMountPointId: jest.fn().mockResolvedValue([]) },
  });
});

afterEach(async () => {
  for (const id of attached) await detachMountPoint(id);
  attached = [];
  jest.useRealTimers();
});

async function attachTracked(mp: DocMountPoint): Promise<Listener> {
  attached.push(mp.id);
  return attach(mp);
}

describe('what a report of a held event loop can name (S13.P29)', () => {
  const open = () => operationsOpenSince(performance.now());

  it('marks a changed file, a vanished path and a folder that arrived while each is handled', async () => {
    const listener = await attachTracked(makeMountPoint());
    const seen: string[][] = [];
    const look = <T>(answer: T) => async () => { seen.push(open()); return answer; };

    mockLstat.mockResolvedValue(fileStat);
    mockProcess.mockImplementationOnce(look({ status: 'unchanged' }));
    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);

    mockLstat.mockRejectedValue(enoent);
    mockRemove.mockImplementationOnce(look(false));
    listener('rename', 'Notes/old.md');
    await jest.advanceTimersByTimeAsync(800);

    mockLstat.mockResolvedValue(dirStat);
    mockWalk.mockImplementationOnce(look([]));
    listener('rename', 'Letters');
    await jest.advanceTimersByTimeAsync(800);

    expect(seen).toEqual(Array(3).fill(['folder watcher: index']));
    expect(open()).toEqual([]);
  });

  it('marks nothing after a handler that failed, and marks the embedding that follows a change', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockResolvedValue(fileStat);
    mockProcess.mockRejectedValueOnce(new Error('EIO'));
    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);
    expect(open()).toEqual([]);

    let during: string[] = [];
    jest.mocked(enqueueEmbeddingJobsForMountPoint).mockImplementationOnce(async () => {
      during = open();
      throw new Error('no profile');
    });
    mockProcess.mockResolvedValueOnce({ status: 'new', chunksCreated: 1 });
    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800 + 2000);
    expect(during).toEqual(['folder watcher: embed']);
    expect(open()).toEqual([]);
  });
});

describe('the embedding that follows a change on disk', () => {
  const embeds = jest.mocked(enqueueEmbeddingJobsForMountPoint);

  async function changeAFile(store: DocMountPoint) {
    const listener = await attachTracked(store);
    mockLstat.mockResolvedValue(fileStat);
    mockProcess.mockResolvedValueOnce({ status: 'new', chunksCreated: 1 });
    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);
    embeds.mockClear();
  }

  it('is not lost when the watcher is restarted while it waits', async () => {
    const store = makeMountPoint();
    await changeAFile(store);
    await refreshMountPoint(store.id);
    await jest.advanceTimersByTimeAsync(2000);
    expect(embeds.mock.calls).toEqual([[store.id]]);
  });

  it('is given up when the store is no longer to be watched', async () => {
    const store = makeMountPoint();
    await changeAFile(store);
    await detachMountPoint(store.id);
    await jest.advanceTimersByTimeAsync(2000);
    expect(embeds).not.toHaveBeenCalled();
  });
});

describe('document-store watcher domain', () => {
  it('indexes a file that was changed, once per burst', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockResolvedValue(fileStat);

    listener('change', 'Notes/plan.md');
    listener('change', 'Notes/plan.md');
    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);

    expect(mockProcess).toHaveBeenCalledTimes(1);
    expect(mockProcess).toHaveBeenCalledWith(
      expect.objectContaining({ basePath: BASE }),
      `${BASE}/Notes/plan.md`,
      'Notes/plan.md',
    );
  });

  it('drops a deleted file from the index', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockRejectedValue(enoent);
    mockRemove.mockResolvedValue(true);

    listener('rename', 'Notes/old.md');
    await jest.advanceTimersByTimeAsync(800);

    expect(mockRemove).toHaveBeenCalledWith(expect.stringMatching(/^mp-/), entryOf('Notes/old.md'), { unless: expect.any(Function) });
  });

  it('looks for a closed file under a new name before its entry goes, and keeps the entry while it cannot tell', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockRejectedValue(enoent);
    const order: string[] = [];
    mockKeep.mockImplementation(async (_mp, [entry]) => {
      order.push(`look for ${entry.relativePath}`);
      return new Set(entry.relativePath === 'unsure.md' ? [entry.id] : []);
    });
    mockRemove.mockImplementation(async (_id, { relativePath }) => { order.push(`drop ${relativePath}`); return true; });

    listener('rename', 'sealed.md');
    await jest.advanceTimersByTimeAsync(800);
    listener('rename', 'unsure.md');
    await jest.advanceTimersByTimeAsync(800);

    expect(mockKeep).toHaveBeenCalledWith(mp, [entryOf('sealed.md')]);
    expect(order).toEqual(['look for sealed.md', 'drop sealed.md', 'look for unsure.md']);
  });

  it('asks the disk again before an entry goes: the file may have come back', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockRejectedValue(enoent);
    listener('rename', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);
    const { unless } = mockRemove.mock.calls[0][2];
    mockListed.mockResolvedValue(true);
    expect(await unless()).toBe(true);
    expect(mockListed).toHaveBeenCalledWith(mp, 'Notes/plan.md');
  });

  it('keeps an upload, whose only bytes are in the database', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockRejectedValue(enoent);
    mockGetRepositories.mockReturnValue({
      docMountPoints,
      docMountFileLinks: { findByMountPointAndPath: jest.fn(async (_id: string, relativePath: string) => ({ ...entryOf(relativePath), source: 'database' })) },
      docMountFiles: { findByMountPointId: jest.fn(async () => [{ ...entryOf('Lore/kept.md'), source: 'database' }, entryOf('Lore/a.md')]) },
    });
    listener('rename', 'letter.md');
    listener('rename', 'Lore');
    await jest.advanceTimersByTimeAsync(800);
    expect(mockRemove.mock.calls.map(c => c[1].relativePath)).toEqual(['Lore/a.md']);
  });

  it('drops nothing when it is the store\'s own folder that left', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockRejectedValue(enoent);
    mockStat.mockRejectedValue(enoent);

    listener('rename', 'Notes/old.md');
    listener('rename', 'Notes');
    await jest.advanceTimersByTimeAsync(800);

    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('drops everything indexed beneath a folder that left', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockRejectedValue(enoent);
    mockGetRepositories.mockReturnValue({
      docMountPoints,
      docMountFiles: {
        findByMountPointId: jest.fn().mockResolvedValue([
          { relativePath: 'Lore/a.md' },
          { relativePath: 'Lore/deep/b.txt' },
          { relativePath: 'Lore2/c.md' },
        ]),
      },
    });

    listener('rename', 'Lore');
    await jest.advanceTimersByTimeAsync(800);

    const removed = mockRemove.mock.calls.map(c => c[1].relativePath);
    expect(removed).toEqual(expect.arrayContaining(['Lore/a.md', 'Lore/deep/b.txt']));
    expect(removed).not.toContain('Lore2/c.md');
  });

  it('indexes every file in a folder that arrived', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockResolvedValue(dirStat);
    mockWalk.mockResolvedValue([
      { relativePath: 'Imported/a.md', absolutePath: `${BASE}/Imported/a.md` },
      { relativePath: 'Imported/b.txt', absolutePath: `${BASE}/Imported/b.txt` },
    ]);

    listener('rename', 'Imported');
    await jest.advanceTimersByTimeAsync(800);

    expect(mockWalk).toHaveBeenCalledWith(BASE, [], ['.git'], 'Imported');
    expect(mockProcess).toHaveBeenCalledTimes(2);
  });

  it('hands the store\'s exclude patterns to the core', async () => {
    const listener = await attachTracked(makeMountPoint({ excludePatterns: ['drafts'] }));

    listener('change', 'drafts/secret.md');
    await jest.advanceTimersByTimeAsync(800);

    expect(mockLstat).not.toHaveBeenCalled();
  });

  it('closes every store\'s watcher on stopMountWatchers', async () => {
    await attachMountPoint(makeMountPoint().id);
    await attachMountPoint(makeMountPoint().id);
    const handles = mockWatch.mock.results.slice(-2).map(r => r.value);

    stopMountWatchers();

    for (const h of handles) expect(h.close).toHaveBeenCalled();
  });

  it('closes the native watcher on detach', async () => {
    const mp = makeMountPoint();
    await attachMountPoint(mp.id);
    const handle = mockWatch.mock.results.at(-1)!.value;

    await detachMountPoint(mp.id);

    expect(handle.close).toHaveBeenCalled();
  });
});

describe('a store that changed under its watcher', () => {
  /** Hold the indexer at its next file until `release`. */
  function holdIndexer() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockProcess.mockImplementationOnce(async () => { await gate; return { status: 'unchanged' }; });
    return release;
  }

  it.each<[string, Partial<DocMountPoint> | null]>([
    ['is in the database now', { mountType: 'database', basePath: '' }],
    ['reads another folder now', { basePath: '/Users/me/Elsewhere' }],
    ['was switched off', { enabled: false }],
    ['was deleted', null],
  ])('leaves an event alone when the store %s', async (_what, change) => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    listener('change', 'Notes/plan.md');
    listener('rename', 'Notes/old.md');
    if (change) rows.set(mp.id, { ...mp, ...change });
    else rows.delete(mp.id);
    mockLstat.mockImplementation(async (abs: string) => {
      if (abs.endsWith('old.md')) throw enoent;
      return fileStat;
    });
    await jest.advanceTimersByTimeAsync(800);

    expect(mockLstat).toHaveBeenCalledTimes(2);
    expect(mockProcess).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('drops no more of a folder that left once it reads another folder, and asks about each file with the store as it is', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockRejectedValue(enoent);
    (mockGetRepositories().docMountFiles.findByMountPointId as jest.Mock)
      .mockResolvedValue(['Letters/one.md', 'Letters/two.md', 'Letters/three.md'].map(entryOf));
    // The patterns change while the first file goes, and the folder while the second does.
    mockRemove
      .mockImplementationOnce(async () => { rows.set(mp.id, { ...mp, excludePatterns: ['drafts'] }); return true; })
      .mockImplementationOnce(async (_id: string, _entry: unknown, { unless }: { unless: () => Promise<boolean> }) => {
        await unless();
        rows.set(mp.id, { ...mp, basePath: '/Users/me/Elsewhere' });
        return true;
      });

    listener('rename', 'Letters');
    await jest.advanceTimersByTimeAsync(800);

    expect(mockRemove.mock.calls.map(([, entry]) => entry.relativePath)).toEqual(['Letters/one.md', 'Letters/two.md']);
    expect(mockStaysClosed).toHaveBeenLastCalledWith(expect.objectContaining({ excludePatterns: ['drafts'] }), entryOf('Letters/two.md'));
    expect(mockListed).toHaveBeenLastCalledWith(expect.objectContaining({ excludePatterns: ['drafts'] }), 'Letters/two.md');
  });

  it('finishes what follows for the files of a folder that have gone from the index when the store cannot be read for the next', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockRejectedValue(enoent);
    (mockGetRepositories().docMountFiles.findByMountPointId as jest.Mock)
      .mockResolvedValue(['Letters/one.md', 'Letters/two.md'].map(entryOf));
    const read = docMountPoints.findById.getMockImplementation()!;
    let isUnreadable = false;
    docMountPoints.findById.mockImplementation(async (id: string) => {
      if (isUnreadable) throw readError('doc_mount_points');
      return read(id);
    });
    mockRemove.mockImplementationOnce(async () => { isUnreadable = true; return true; });

    listener('rename', 'Letters');
    await jest.advanceTimersByTimeAsync(1500);
    docMountPoints.findById.mockImplementation(read);

    expect(mockRemove.mock.calls.map(([, entry]) => entry.relativePath)).toEqual(['Letters/one.md']);
    expect(mockTotals).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledWith(mp.id);
  });

  it('indexes with the patterns the store has now', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    rows.set(mp.id, { ...mp, includePatterns: ['*.txt'] });
    mockLstat.mockResolvedValue(fileStat);
    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);
    expect(mockProcess).toHaveBeenCalledWith(expect.objectContaining({ includePatterns: ['*.txt'] }), `${BASE}/Notes/plan.md`, 'Notes/plan.md');
  });

  it('indexes nothing when the store cannot be read, and goes on watching', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockResolvedValue(fileStat);
    docMountPoints.findById.mockRejectedValueOnce(new Error('database is locked'));
    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);
    expect(mockProcess).not.toHaveBeenCalled();

    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);
    expect(mockProcess).toHaveBeenCalledTimes(1);
  });

  it('gets no watcher while it is being converted', async () => {
    await attachMountPoint(makeMountPoint({ conversionStatus: 'converting' }).id);
    expect(mockWatch).not.toHaveBeenCalled();
  });

  it('keeps its watcher when a restart cannot read the store', async () => {
    const mp = makeMountPoint();
    await attachTracked(mp);
    const handle = mockWatch.mock.results.at(-1)!.value;
    docMountPoints.findById.mockRejectedValueOnce(new Error('database is locked'));
    await expect(refreshMountPoint(mp.id)).rejects.toThrow('database is locked');
    expect(handle.close).not.toHaveBeenCalled();
  });

  it('is detached only when the file being indexed is done, and starts no other', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockResolvedValue(dirStat);
    mockWalk.mockResolvedValue(['a.md', 'b.md'].map((name) => ({ relativePath: `In/${name}`, absolutePath: `${BASE}/In/${name}` })));
    const release = holdIndexer();
    listener('rename', 'In');
    await jest.advanceTimersByTimeAsync(800);

    let detached = false;
    const detaching = detachMountPoint(mp.id).then(() => { detached = true; });
    await jest.advanceTimersByTimeAsync(1000);
    expect(detached).toBe(false);

    release();
    await detaching;
    expect(mockProcess.mock.calls.map(c => c[2])).toEqual(['In/a.md']);
  });

  // The watcher asks the disk what an event was before any handler runs. A
  // store being converted is still a folder, enabled and on the same path.
  it.each<[string, (id: string) => Promise<void> | void]>([
    ['the store was detached', (id) => detachMountPoint(id)],
    ['the store was restarted and then detached', async (id) => { await refreshMountPoint(id); await detachMountPoint(id); }],
    ['every watcher was stopped', () => stopMountWatchers()],
    ['the store was detached and is watched again', async (id) => { await detachMountPoint(id); await attachMountPoint(id); }],
  ])('starts nothing for an event the disk answers after %s', async (_what, stop) => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    const answers: Array<() => void> = [];
    mockLstat.mockImplementation((abs: string) => new Promise((resolve, reject) => {
      answers.push(() => (abs.endsWith('old.md') ? reject(enoent) : resolve(abs.endsWith('In') ? dirStat : fileStat)));
    }));
    mockWalk.mockResolvedValue([{ relativePath: 'In/a.md', absolutePath: `${BASE}/In/a.md` }]);
    listener('change', 'Notes/plan.md');
    listener('rename', 'Notes/old.md');
    listener('rename', 'In');
    await jest.advanceTimersByTimeAsync(800);
    expect(answers).toHaveLength(3);

    await stop(mp.id);
    for (const answer of answers) answer();
    await jest.advanceTimersByTimeAsync(1000);

    expect(mockProcess).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
    expect(mockWalk).not.toHaveBeenCalled();
  });

  it('indexes a file whose event the disk answers after a restart', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    let answer!: () => void;
    mockLstat.mockReturnValue(new Promise((resolve) => { answer = () => resolve(fileStat); }));
    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(800);
    await refreshMountPoint(mp.id);
    answer();
    await jest.advanceTimersByTimeAsync(0);
    expect(mockProcess).toHaveBeenCalledTimes(1);
  });

  it('finishes an arrived folder through a restart', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockResolvedValue(dirStat);
    mockWalk.mockResolvedValue(['a.md', 'b.md'].map((name) => ({ relativePath: `In/${name}`, absolutePath: `${BASE}/In/${name}` })));
    const release = holdIndexer();
    listener('rename', 'In');
    await jest.advanceTimersByTimeAsync(800);

    const restarting = refreshMountPoint(mp.id);
    release();
    await restarting;
    expect(mockProcess.mock.calls.map(c => c[2])).toEqual(['In/a.md', 'In/b.md']);
    expect(mockWatch).toHaveBeenCalledTimes(2);
  });

  it('says so when the file does not finish, each time it is asked, and can be watched again', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockResolvedValue(fileStat);
    const release = holdIndexer();
    listener('change', 'huge.pdf');
    await jest.advanceTimersByTimeAsync(800);

    for (let attempt = 0; attempt < 2; attempt++) {
      const outcome = detachMountPoint(mp.id).then(() => null, (err: unknown) => err);
      await jest.advanceTimersByTimeAsync(30_000);
      expect(await outcome).toBeInstanceOf(WatcherStillWorkingError);
    }

    const restarting = refreshMountPoint(mp.id);
    await jest.advanceTimersByTimeAsync(30_000);
    await restarting;
    expect(mockWatch).toHaveBeenCalledTimes(2);
    release();
    await jest.advanceTimersByTimeAsync(0);
    await expect(detachMountPoint(mp.id)).resolves.toBeUndefined();
  });

  it('does not hold up a detach for good when its folder does not answer', async () => {
    const mp = makeMountPoint();
    mockAccess.mockReturnValue(new Promise(() => undefined));
    const starting = attachMountPoint(mp.id);
    const detaching = detachMountPoint(mp.id);
    await jest.advanceTimersByTimeAsync(30_000);
    await Promise.all([starting, detaching]);
    expect(mockWatch).not.toHaveBeenCalled();
  });
});

describe('an outside edit to a hard-linked file (#1036)', () => {
  async function change(status: string) {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockResolvedValue(fileStat);
    mockProcess.mockResolvedValue({ status, chunksCreated: 1 });
    listener('change', 'notes/plan.md');
    await jest.advanceTimersByTimeAsync(1100);
    expect(mockProcess).toHaveBeenCalledTimes(1);
    return mp;
  }

  it('is carried to the file\'s other names', async () => {
    const mp = await change('modified');

    expect((reindexLinkGroupSiblings as jest.Mock).mock.calls).toEqual([[mp.id, 'notes/plan.md']]);
  });

  it.each(['new', 'unchanged', 'in-cloud', 'empty', 'unsupported'])('asks for nothing when the file is %s', async (status) => {
    await change(status);

    expect(reindexLinkGroupSiblings).not.toHaveBeenCalled();
  });
});

describe('realtime hints for outside changes', () => {
  it('announces a changed file once per burst', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockResolvedValue(fileStat);
    mockProcess.mockResolvedValue({ status: 'modified', chunksCreated: 1 });

    listener('change', 'Notes/a.md');
    listener('change', 'Notes/b.md');
    await jest.advanceTimersByTimeAsync(1100);

    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledWith(mp.id);
  });

  it('hands an edited picture to the indexer, and announces it when its entry changed (#1032)', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);
    mockLstat.mockResolvedValue(fileStat);
    mockProcess.mockResolvedValue({ status: 'modified', chunksCreated: 0 });

    listener('change', 'images/lighthouse.webp');
    await jest.advanceTimersByTimeAsync(1100);

    expect(mockProcess).toHaveBeenCalledWith(mp, `${BASE}/images/lighthouse.webp`, 'images/lighthouse.webp');
    expect(mockPublish).toHaveBeenCalledWith(mp.id);
  });

  it('says nothing of a picture that has no entry', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockResolvedValue(fileStat);
    mockProcess.mockResolvedValue({ status: 'unsupported' });

    listener('change', 'images/lighthouse.webp');
    await jest.advanceTimersByTimeAsync(1100);

    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('does not hear of the files a save makes beside a document (S8.P12)', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockRejectedValue(Object.assign(new Error('gone'), { code: 'ENOENT' }));

    for (const suffix of ['qtwrite', 'qtkeep']) listener('rename', `Notes/.a.md.3f2504e0-4f89-41d3-9a0c-0305e82c3301.${suffix}`);
    await jest.advanceTimersByTimeAsync(1100);

    expect(mockLstat).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('announces a removed file and a folder that arrived or left', async () => {
    const mp = makeMountPoint();
    const listener = await attachTracked(mp);

    mockLstat.mockRejectedValue(enoent);
    mockRemove.mockResolvedValue(true);
    listener('rename', 'Notes/old.md');
    await jest.advanceTimersByTimeAsync(1100);
    expect(mockPublish).toHaveBeenCalledTimes(1);

    mockRemove.mockResolvedValue(false);
    listener('rename', 'Empty');
    await jest.advanceTimersByTimeAsync(1100);
    expect(mockPublish).toHaveBeenCalledTimes(2);

    mockLstat.mockResolvedValue(dirStat);
    mockWalk.mockResolvedValue([]);
    listener('rename', 'New Folder');
    await jest.advanceTimersByTimeAsync(1100);
    expect(mockPublish).toHaveBeenCalledTimes(3);
  });

  it('says nothing when a file is unchanged', async () => {
    const listener = await attachTracked(makeMountPoint());
    mockLstat.mockResolvedValue(fileStat);

    listener('change', 'Notes/plan.md');
    await jest.advanceTimersByTimeAsync(1100);

    expect(mockPublish).not.toHaveBeenCalled();
  });
});

describe('polling snapshot', () => {
  const file = (relativePath: string) => ({ relativePath, absolutePath: `${BASE}/${relativePath}` });

  it('snapshots the store by walking it when QUILLTAP_WATCHER_POLLING=1', async () => {
    process.env.QUILLTAP_WATCHER_POLLING = '1';
    mockWalk.mockResolvedValue([]);
    const mp = makeMountPoint();
    attached.push(mp.id);

    await attachMountPoint(mp.id);
    await jest.advanceTimersByTimeAsync(0);

    expect(mockWatch).not.toHaveBeenCalled();
    expect(mockWalk).toHaveBeenCalledWith(BASE, [], ['.git'], '', []);
  });

  it('indexes what changed or arrived between walks, and drops what left', async () => {
    process.env.QUILLTAP_WATCHER_POLLING = '1';
    const mtimes: Record<string, number> = { 'kept.md': 1, 'edited.md': 1, 'gone.md': 1 };
    mockStat.mockImplementation(async (abs: string) => (abs === BASE ? dirStat : {
      mtimeMs: mtimes[abs.slice(BASE.length + 1)],
      size: 10,
    }));
    mockWalk.mockResolvedValue([file('kept.md'), file('edited.md'), file('gone.md'), file('song.m4a')]);
    const mp = makeMountPoint();
    attached.push(mp.id);
    await attachMountPoint(mp.id);
    await jest.advanceTimersByTimeAsync(0);

    // The baseline walk indexes nothing — the startup scan covers it.
    expect(mockStat).not.toHaveBeenCalledWith(`${BASE}/song.m4a`);
    expect(mockProcess).not.toHaveBeenCalled();

    mtimes['edited.md'] = 2;
    mtimes['new.md'] = 1;
    mockLstat.mockImplementation(async (abs: string) => {
      if (abs.endsWith('gone.md')) throw enoent;
      return fileStat;
    });
    mockWalk.mockResolvedValue([file('kept.md'), file('edited.md'), file('new.md')]);
    await jest.advanceTimersByTimeAsync(2000 + 800);

    const processed = mockProcess.mock.calls.map(c => c[2]);
    expect(processed.sort()).toEqual(['edited.md', 'new.md']);
    expect(mockRemove.mock.calls.map(c => c[1].relativePath)).toEqual(['gone.md']);
  });

  it('keeps the index while the store\'s folder is away, and picks up where it was when it returns', async () => {
    process.env.QUILLTAP_WATCHER_POLLING = '1';
    let away = false;
    mockStat.mockImplementation(async (abs: string) => {
      if (away) throw enoent;
      return abs === BASE ? dirStat : { mtimeMs: 1, size: 10 };
    });
    mockLstat.mockImplementation(async () => { throw enoent; });
    // A walk of a folder that is not there finds nothing and does not throw.
    mockWalk.mockImplementation(async () => (away ? [] : [file('a.md'), file('b.md')]));
    const mp = makeMountPoint();
    attached.push(mp.id);
    await attachMountPoint(mp.id);
    await jest.advanceTimersByTimeAsync(0);

    away = true;
    await jest.advanceTimersByTimeAsync(10_000);
    expect(mockRemove).not.toHaveBeenCalled();

    away = false;
    mockWalk.mockResolvedValue([file('a.md')]); // b.md was deleted while it was away
    await jest.advanceTimersByTimeAsync(2000 + 800);
    expect(mockProcess).not.toHaveBeenCalled();
    expect(mockRemove.mock.calls.map(c => c[1].relativePath)).toEqual(['b.md']);
  });
});
