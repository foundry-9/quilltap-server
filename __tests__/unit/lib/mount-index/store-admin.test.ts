/**
 * Store administration rules (`lib/mount-index/store-admin.ts`): what may be
 * done to a document store as a whole, and in what order a conversion's steps
 * run.
 */

import {
  convertStoreToDatabase,
  createStore,
  deconvertStoreToFilesystem,
  deleteStore,
  scanStore,
  settleInterruptedStoreWork,
  StoreAdminError,
  updateStore,
} from '@/lib/mount-index/store-admin';
import { getRepositories } from '@/lib/repositories/factory';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { BUILT_IN_STORES } from '@/lib/mount-index/built-in-store-ids';
import {
  adoptDiskAsSource,
  ConvertIncompleteError,
  convertMountPointToDatabase,
  DeconvertIncompleteError,
  validateDeconvertTarget,
  writeStoreToDirectory,
} from '@/lib/mount-index/conversion';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { detachMountPoint, refreshMountPoint, WatcherStillWorkingError } from '@/lib/mount-index/watcher';
import { deleteStoreCascade, StoreBusyError } from '@/lib/mount-index/delete-store-cascade';
import { MountPointNameTakenError } from '@/lib/database/repositories/doc-mount-points.repository';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { sqliteError } from '@/__tests__/helpers/sqlite-fault';

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});

jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(async () => 'mp-generalMountPointId'),
  getBuiltInStoreIdOrThrow: jest.fn(async (pointer: string) => `mp-${pointer}`),
}));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/characters/vault/scaffold', () => ({ scaffoldCharacterMount: jest.fn(async () => undefined) }));
jest.mock('@/lib/database/repositories/doc-mount-points.repository', () => {
  class MockMountPointNameTakenError extends Error {}
  return { MountPointNameTakenError: MockMountPointNameTakenError };
});
jest.mock('@/lib/mount-index/base-path-availability', () => ({
  checkBasePathAvailability: jest.fn(async () => ({ available: true })),
}));
jest.mock('@/lib/mount-index/conversion', () => {
  class MockDeconvertIncompleteError extends Error {
    constructor(public result: unknown, public targetPath: string) {
      super('2 files could not be written');
    }
  }
  class MockConvertIncompleteError extends Error {
    constructor(public result: unknown) {
      super('1 file could not be moved into the database');
    }
  }
  return {
    ConvertIncompleteError: MockConvertIncompleteError,
    DeconvertIncompleteError: MockDeconvertIncompleteError,
    adoptDiskAsSource: jest.fn(),
    convertMountPointToDatabase: jest.fn(),
    validateDeconvertTarget: jest.fn(),
    writeStoreToDirectory: jest.fn(),
  };
});
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(),
}));
jest.mock('@/lib/mount-index/scanner', () => ({ scanMountPoint: jest.fn() }));
jest.mock('@/lib/mount-index/delete-store-cascade', () => {
  class MockStoreBusyError extends Error {
    constructor(public mountPointId: string, public busyWith: 'conversion' | 'scan') {
      super(busyWith === 'scan' ? 'This mount point is being scanned' : 'A conversion is in progress');
    }
  }
  return { StoreBusyError: MockStoreBusyError, deleteStoreCascade: jest.fn(() => ({ links: 2 })) };
});
jest.mock('@/lib/mount-index/watcher', () => ({
  attachMountPoint: jest.fn(async () => undefined),
  detachMountPoint: jest.fn(async () => undefined),
  refreshMountPoint: jest.fn(async () => undefined),
  WatcherStillWorkingError: class extends Error {},
}));

function makeStore(overrides: Partial<DocMountPoint> = {}): DocMountPoint {
  return {
    id: 'mp-1',
    name: 'Lore',
    basePath: '',
    mountType: 'database',
    storeType: 'documents',
    includePatterns: [],
    excludePatterns: [],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    ...overrides,
  } as DocMountPoint;
}

const okScan = { mountPointId: 'mp-1', filesScanned: 2, filesNew: 0, filesModified: 0, filesDeleted: 0, filesInCloud: 0, chunksCreated: 0, errors: [] };

type OwnerRow = { id: string; name: string; archivedAt?: string | null };

/** The two reads of "whose store is this"; nobody's until a test says so. */
function ownerReads() {
  return {
    findByStorePointerRaw: jest.fn(async (): Promise<OwnerRow | null> => null),
    findByStorePointerRawOrThrow: jest.fn(async (): Promise<OwnerRow | null> => null),
  };
}

/** A repository set over one store row, recording the order of what is done to it. */
function makeRepos(store: DocMountPoint | null, calls: string[] = []) {
  let row = store;
  const repos = {
    docMountPoints: {
      findById: jest.fn(async () => (row ? { ...row } : null)),
      findAll: jest.fn(async () => (row ? [{ ...row }] : [])),
      findNameHolder: jest.fn(async () => null as DocMountPoint | null),
      create: jest.fn(async (data: Partial<DocMountPoint>) => ({ ...makeStore(), ...data }) as DocMountPoint),
      update: jest.fn(async (_id: string, patch: Partial<DocMountPoint>) => {
        calls.push(`update:${patch.mountType ?? Object.keys(patch).join(',')}`);
        row = row ? ({ ...row, ...patch } as DocMountPoint) : row;
        return row ? { ...row } : null;
      }),
      // As the repository's one transaction: a name and a store type are written during a conversion.
      updateSettingsUnlessConverting: jest.fn(async (_id: string, settings: Partial<DocMountPoint>) => {
        const bound = Object.keys(settings).some((key) => key !== 'name' && key !== 'storeType');
        if (!row || (bound && (row.conversionStatus === 'converting' || row.conversionStatus === 'deconverting'))) return false;
        calls.push(`settings:${Object.keys(settings).join(',')}`);
        row = { ...row, ...settings } as DocMountPoint;
        return true;
      }),
      updateConversionStatus: jest.fn(async (_id: string, status: DocMountPoint['conversionStatus'], _error?: string) => {
        calls.push(`status:${status}`);
        if (row) row = { ...row, conversionStatus: status };
      }),
      updateScanStatus: jest.fn(async (_id: string, status: DocMountPoint['scanStatus']) => {
        calls.push(`scan-status:${status}`);
        if (row) row = { ...row, scanStatus: status };
      }),
      // The claims are compare-and-set, as the repository's single UPDATE is:
      // the check and the write happen with no await between them.
      beginConversion: jest.fn(async (_id: string, status: 'converting' | 'deconverting') => {
        if (!row || row.scanStatus === 'scanning') return false;
        if (row.conversionStatus === 'converting' || row.conversionStatus === 'deconverting') return false;
        calls.push(`status:${status}`);
        row = { ...row, conversionStatus: status };
        return true;
      }),
      beginScan: jest.fn(async (_id: string) => {
        if (!row || row.scanStatus === 'scanning') return false;
        if (row.conversionStatus === 'converting' || row.conversionStatus === 'deconverting') return false;
        calls.push('scan-claim');
        row = { ...row, scanStatus: 'scanning' };
        return true;
      }),
    },
    docMountFileLinks: {
      findMovedByConversion: jest.fn(async () => []),
      sweepOrphanedFiles: jest.fn(async () => {
        calls.push('sweep');
        return 3;
      }),
    },
    characters: ownerReads(),
    projects: ownerReads(),
    groups: ownerReads(),
  };
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  return repos;
}

async function refusal(run: () => Promise<unknown>): Promise<StoreAdminError> {
  const error = await run().then(() => null, e => e);
  expect(error).toBeInstanceOf(StoreAdminError);
  return error as StoreAdminError;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(validateDeconvertTarget).mockResolvedValue(undefined);
  jest.mocked(scanMountPoint).mockResolvedValue({ ...okScan });
  jest.mocked(enqueueEmbeddingJobsForMountPoint).mockResolvedValue(0);
});

describe('updateStore', () => {
  it('refuses to relabel a database-backed store as a folder', async () => {
    const repos = makeRepos(makeStore({ mountType: 'database' }));

    const error = await refusal(() => updateStore('mp-1', { mountType: 'filesystem', basePath: '/srv/lore' }));

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('Deconvert');
    expect(repos.docMountPoints.updateSettingsUnlessConverting).not.toHaveBeenCalled();
  });

  it('does not send the owner of a project\'s store to Deconvert, which would refuse it', async () => {
    const repos = makeRepos(makeStore());
    repos.projects.findByStorePointerRawOrThrow.mockResolvedValue({ id: 'p1', name: 'The Lighthouse' });

    const error = await refusal(() => updateStore('mp-1', { mountType: 'filesystem', basePath: '/srv/lore' }));

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('The Lighthouse');
    expect(error.message).not.toContain('Deconvert');
  });

  it('does not send Quilltap General to Deconvert either (L383)', async () => {
    makeRepos(makeStore({ id: 'mp-generalMountPointId' }));

    const error = await refusal(() => updateStore('mp-generalMountPointId', { mountType: 'filesystem', basePath: '/srv/lore' }));

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('Quilltap General');
    expect(error.message).not.toContain('Deconvert');
  });

  it('refuses to relabel a folder-backed store as database-backed', async () => {
    const repos = makeRepos(makeStore({ mountType: 'obsidian', basePath: '/vault' }));

    const error = await refusal(() => updateStore('mp-1', { mountType: 'database', basePath: '' }));

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('Convert');
    expect(repos.docMountPoints.updateSettingsUnlessConverting).not.toHaveBeenCalled();
  });

  it('allows a folder-backed store to move between Filesystem and Obsidian', async () => {
    const repos = makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault' }));

    const updated = await updateStore('mp-1', { mountType: 'obsidian' });

    expect(updated.mountType).toBe('obsidian');
    expect(repos.docMountPoints.updateSettingsUnlessConverting).toHaveBeenCalledWith('mp-1', { mountType: 'obsidian' });
    expect(refreshMountPoint).toHaveBeenCalledWith('mp-1');
  });

  // L173: a conversion goes by these to its end.
  it.each([
    [{ basePath: '/srv/other' }],
    [{ includePatterns: ['*.txt'] }],
    [{ excludePatterns: [] }],
    [{ enabled: false }],
    [{ mountType: 'obsidian' as const }],
    [{ name: 'Tales', enabled: false }],
  ])('refuses %j while a conversion holds the store', async (patch) => {
    const repos = makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault', conversionStatus: 'converting' }));
    expect((await refusal(() => updateStore('mp-1', patch))).code).toBe('CONFLICT');
    expect(repos.docMountPoints.updateSettingsUnlessConverting).not.toHaveBeenCalled();
    expect(refreshMountPoint).not.toHaveBeenCalled();
  });

  it('refuses a setting when a conversion claims the store after the check, and does not rename it either', async () => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault' }), calls);
    repos.docMountPoints.findNameHolder.mockImplementation(async () => {
      await repos.docMountPoints.beginConversion('mp-1', 'converting');
      return null;
    });
    expect((await refusal(() => updateStore('mp-1', { name: 'Tales', enabled: false }))).code).toBe('CONFLICT');
    expect(calls).toEqual(['status:converting']);
    expect(refreshMountPoint).not.toHaveBeenCalled();
  });

  it('renames a store that is being converted, and does not restart its watcher', async () => {
    makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault', conversionStatus: 'converting' }));
    expect((await updateStore('mp-1', { name: 'Tales' })).name).toBe('Tales');
    expect(refreshMountPoint).not.toHaveBeenCalled();
  });

  it('answers NOT_FOUND for a store that is not there', async () => {
    makeRepos(null);
    expect((await refusal(() => updateStore('nope', { enabled: false }))).code).toBe('NOT_FOUND');
  });

  it('refuses to rename a live character vault', async () => {
    const repos = makeRepos(makeStore());
    repos.characters.findByStorePointerRaw.mockResolvedValue({ id: 'c1', name: 'Friday' });

    const error = await refusal(() => updateStore('mp-1', { name: 'Elsewhere' }));

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('Friday');
  });

  it('turns a name taken at write time into a CONFLICT, not a fault', async () => {
    const repos = makeRepos(makeStore());
    repos.docMountPoints.updateSettingsUnlessConverting.mockRejectedValue(new MountPointNameTakenError('taken' as never, 'x' as never));

    expect((await refusal(() => updateStore('mp-1', { name: 'Taken', enabled: false }))).code).toBe('CONFLICT');
    // The name and the settings are one write, so there is no half of it to follow.
    expect(repos.docMountPoints.updateSettingsUnlessConverting).toHaveBeenCalledWith('mp-1', { name: 'Taken', enabled: false });
    expect(repos.docMountPoints.update).not.toHaveBeenCalled();
    expect(refreshMountPoint).not.toHaveBeenCalled();
  });
});

describe('deleteStore', () => {
  it('stops the watcher, then tears the store down', async () => {
    makeRepos(makeStore());
    const result = await deleteStore('mp-1');
    expect(detachMountPoint).toHaveBeenCalledWith('mp-1');
    expect(deleteStoreCascade).toHaveBeenCalledWith('mp-1', { refuseWhileBusy: true });
    expect(result).toEqual({ name: 'Lore', deleted: { links: 2 } });
  });

  // D4: a claim taken while the watcher was being stopped. The cascade's own
  // in-transaction check refuses; the store stays and gets its watcher back.
  it('answers CONFLICT when a scan claimed the store after the checks', async () => {
    makeRepos(makeStore());
    jest.mocked(deleteStoreCascade).mockImplementationOnce(() => {
      throw new StoreBusyError('mp-1', 'scan');
    });

    const error = await refusal(() => deleteStore('mp-1'));

    expect(error.code).toBe('CONFLICT');
    expect(detachMountPoint).toHaveBeenCalledWith('mp-1');
    expect(refreshMountPoint).toHaveBeenCalled();
  });

  it('is NOT_FOUND for a store that is not there', async () => {
    makeRepos(null);
    expect((await refusal(() => deleteStore('mp-1'))).code).toBe('NOT_FOUND');
    expect(deleteStoreCascade).not.toHaveBeenCalled();
  });

  // A conversion or scan goes on writing links and content after its awaits;
  // deleted underneath, it would write them for a store that no longer exists.
  it.each([
    ['a conversion', { conversionStatus: 'converting' }],
    ['a deconversion', { conversionStatus: 'deconverting' }],
    ['a scan', { scanStatus: 'scanning' }],
  ] as const)('refuses while %s holds the store', async (_what, state) => {
    makeRepos(makeStore(state as Partial<DocMountPoint>));
    expect((await refusal(() => deleteStore('mp-1'))).code).toBe('CONFLICT');
    expect(detachMountPoint).not.toHaveBeenCalled();
    expect(deleteStoreCascade).not.toHaveBeenCalled();
  });

  it('refuses a live character vault and names its owner', async () => {
    const repos = makeRepos(makeStore({ storeType: 'character' }));
    repos.characters.findByStorePointerRaw.mockResolvedValue({ id: 'c1', name: 'Ada' });
    const error = await refusal(() => deleteStore('mp-1'));
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('Ada');
    expect(deleteStoreCascade).not.toHaveBeenCalled();
  });
});

describe('createStore', () => {
  const input = { name: 'New', basePath: '', mountType: 'database' as const, storeType: 'documents' as const, enabled: true };

  it('turns a name taken at write time into a CONFLICT, not a fault', async () => {
    const repos = makeRepos(null);
    repos.docMountPoints.create.mockRejectedValue(new MountPointNameTakenError('taken' as never, 'x' as never));

    expect((await refusal(() => createStore(input))).code).toBe('CONFLICT');
  });

  it('refuses a name another store holds', async () => {
    const repos = makeRepos(null);
    repos.docMountPoints.findNameHolder.mockResolvedValue(makeStore({ id: 'other', name: 'new' }));

    const error = await refusal(() => createStore(input));

    expect(error.code).toBe('CONFLICT');
    expect(repos.docMountPoints.create).not.toHaveBeenCalled();
  });
});

describe('scanStore', () => {
  it('reports an unreachable folder as UNAVAILABLE and queues nothing', async () => {
    makeRepos(makeStore({ mountType: 'filesystem', basePath: '/Volumes/Gone' }));
    jest.mocked(scanMountPoint).mockResolvedValue({
      ...okScan,
      filesScanned: 0,
      errors: ["The path '/Volumes/Gone' does not exist."],
      unavailable: "The path '/Volumes/Gone' does not exist.",
    });

    const error = await refusal(() => scanStore('mp-1'));

    expect(error.code).toBe('UNAVAILABLE');
    expect(error.message).toContain('/Volumes/Gone');
    expect(enqueueEmbeddingJobsForMountPoint).not.toHaveBeenCalled();
  });

  it('refuses while a conversion is moving the store', async () => {
    makeRepos(makeStore({ conversionStatus: 'deconverting' }));

    expect((await refusal(() => scanStore('mp-1'))).code).toBe('CONFLICT');
    expect(scanMountPoint).not.toHaveBeenCalled();
  });

  it('scans and queues embeddings otherwise', async () => {
    makeRepos(makeStore());
    jest.mocked(enqueueEmbeddingJobsForMountPoint).mockResolvedValue(4);

    expect(await scanStore('mp-1')).toEqual({ scanResult: okScan, embeddingJobsEnqueued: 4 });
  });

  it('refuses a store that is already being scanned', async () => {
    makeRepos(makeStore({ scanStatus: 'scanning' }));

    const error = await refusal(() => scanStore('mp-1'));

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('already being scanned');
    expect(scanMountPoint).not.toHaveBeenCalled();
  });

  // #428: both requests read an idle store before either marks it.
  it('lets one of two scans that arrive together run, and refuses the other', async () => {
    const repos = makeRepos(makeStore());
    jest.mocked(scanMountPoint).mockImplementation(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      await repos.docMountPoints.updateScanStatus('mp-1', 'idle');
      return { ...okScan };
    });

    const outcomes = await Promise.allSettled([scanStore('mp-1'), scanStore('mp-1')]);

    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toBeInstanceOf(StoreAdminError);
    expect(refused[0].reason.code).toBe('CONFLICT');
    expect(scanMountPoint).toHaveBeenCalledTimes(1);
    expect(repos.docMountPoints.beginScan).toHaveBeenCalledTimes(2);

    // The claim was released with the scan: the store can be scanned again.
    await expect(scanStore('mp-1')).resolves.toBeDefined();
  });

  it('releases the claim when the scanner throws', async () => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore(), calls);
    jest.mocked(scanMountPoint).mockRejectedValue(new Error('disk on fire'));

    await expect(scanStore('mp-1')).rejects.toThrow('disk on fire');

    expect(calls).toEqual(['scan-claim', 'scan-status:error']);
    expect(repos.docMountPoints.updateScanStatus).toHaveBeenCalledWith('mp-1', 'error', 'disk on fire');
  });
});

describe('convertStoreToDatabase: an incomplete move', () => {
  // D1: a conversion that could not move every file must not switch the store.
  it('leaves the store folder-backed and answers INCOMPLETE when a file was not moved', async () => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault' }), calls);
    jest.mocked(convertMountPointToDatabase).mockRejectedValue(
      new ConvertIncompleteError({ errors: [{ relativePath: 'a.md', error: 'EACCES' }] } as never),
    );

    const error = await refusal(() => convertStoreToDatabase('mp-1'));

    expect(error.code).toBe('INCOMPLETE');
    expect(calls).toEqual(['status:converting', 'status:error']);
    expect(repos.docMountPoints.update).not.toHaveBeenCalled();
  });
});

describe('a conversion goes by the store as it is under its claim', () => {
  it('converts the folder the store has by then', async () => {
    const repos = makeRepos(makeStore({ mountType: 'filesystem', basePath: '/old' }));
    const claim = repos.docMountPoints.beginConversion.getMockImplementation()!;
    repos.docMountPoints.beginConversion.mockImplementation(async (id, status) => {
      await repos.docMountPoints.updateSettingsUnlessConverting('mp-1', { basePath: '/new' });
      return claim(id, status);
    });
    jest.mocked(convertMountPointToDatabase).mockRejectedValue(new Error('enough'));

    await expect(convertStoreToDatabase('mp-1')).rejects.toThrow('enough');

    expect(convertMountPointToDatabase).toHaveBeenCalledWith(expect.objectContaining({ basePath: '/new' }));
  });

  // The look at the target takes time, in which another request can convert the store or switch it off.
  it.each<[string, Partial<DocMountPoint>]>([
    ['was deconverted elsewhere', { mountType: 'filesystem', basePath: '/first' }],
    ['was switched off', { enabled: false }],
  ])('gives the claim back when the store %s meanwhile', async (_what, change) => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore(), calls);
    jest.mocked(validateDeconvertTarget).mockImplementation(async () => {
      await repos.docMountPoints.update('mp-1', change);
      calls.length = 0;
    });

    expect((await refusal(() => deconvertStoreToFilesystem('mp-1', '/second'))).code).toBe('CONFLICT');

    expect(calls).toEqual(['status:deconverting', 'status:idle']);
    expect(writeStoreToDirectory).not.toHaveBeenCalled();
  });

  it('does not start while the watcher is still indexing a file', async () => {
    const calls: string[] = [];
    makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault' }), calls);
    jest.mocked(detachMountPoint).mockRejectedValueOnce(new WatcherStillWorkingError('mp-1'));

    expect((await refusal(() => convertStoreToDatabase('mp-1'))).code).toBe('CONFLICT');

    expect(calls).toEqual(['status:converting', 'status:error']);
    expect(convertMountPointToDatabase).not.toHaveBeenCalled();
    expect(refreshMountPoint).toHaveBeenCalledWith('mp-1');
  });
});

describe('deconvertStoreToFilesystem', () => {
  /** A deconversion that would go through. */
  function writable() {
    jest.mocked(writeStoreToDirectory).mockResolvedValue({
      mountPointId: 'mp-1', filesWritten: 1, foldersWritten: 0, blobsWritten: 0, bytesWritten: 1, errors: [],
    });
    jest.mocked(adoptDiskAsSource).mockResolvedValue({ linksAdopted: 1, linksLeft: 0, linksKeptInDatabase: 0 });
  }

  it.each([
    ['a character\'s vault', 'characters', { id: 'c1', name: 'Ada' }],
    ['an archived character\'s vault', 'characters', { id: 'c1', name: 'Ada', archivedAt: '2026-01-02T00:00:00.000Z' }],
    ['a project\'s own store', 'projects', { id: 'p1', name: 'Ada' }],
    ['a group\'s own store', 'groups', { id: 'g1', name: 'Ada' }],
  ] as const)('refuses %s before it looks at the target, and names the owner (L175)', async (_what, kind, owner) => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore(), calls);
    writable();
    repos[kind].findByStorePointerRaw.mockResolvedValue(owner);
    repos[kind].findByStorePointerRawOrThrow.mockResolvedValue(owner);

    const error = await refusal(() => deconvertStoreToFilesystem('mp-1', '/out'));

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('Ada');
    expect(validateDeconvertTarget).not.toHaveBeenCalled();
    expect(writeStoreToDirectory).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('does not take an owner it could not read for no owner', async () => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore(), calls);
    writable();
    // As the repository fails: the ordinary read answers null, the strict one throws.
    repos.projects.findByStorePointerRawOrThrow.mockRejectedValue(new Error('disk I/O error'));

    await expect(deconvertStoreToFilesystem('mp-1', '/out')).rejects.toThrow('disk I/O error');

    expect(writeStoreToDirectory).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it.each(BUILT_IN_STORES.map(({ pointer, name }) => [name, pointer] as const))(
    'refuses %s, which every instance must have (L342, L383)',
    async (name, pointer) => {
      const calls: string[] = [];
      const repos = makeRepos(makeStore({ id: `mp-${pointer}` }), calls);
      writable();

      const error = await refusal(() => deconvertStoreToFilesystem(`mp-${pointer}`, '/out'));

      expect(error.code).toBe('CONFLICT');
      expect(error.message).toContain(name);
      expect(validateDeconvertTarget).not.toHaveBeenCalled();
      expect(writeStoreToDirectory).not.toHaveBeenCalled();
      expect(repos.docMountPoints.update).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    },
  );

  it('does not take a built-in store it could not look up for a store of the person\'s own', async () => {
    const calls: string[] = [];
    makeRepos(makeStore(), calls);
    writable();
    jest.mocked(getBuiltInStoreIdOrThrow).mockRejectedValueOnce(new Error('disk I/O error'));

    await expect(deconvertStoreToFilesystem('mp-1', '/out')).rejects.toThrow('disk I/O error');

    expect(writeStoreToDirectory).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('leaves the store in the database when it came to belong to someone while its files were written', async () => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore(), calls);
    writable();
    jest.mocked(writeStoreToDirectory).mockImplementation(async () => {
      repos.characters.findByStorePointerRawOrThrow.mockResolvedValue({ id: 'c1', name: 'Ada' });
      return { mountPointId: 'mp-1', filesWritten: 1, foldersWritten: 0, blobsWritten: 0, bytesWritten: 1, errors: [] };
    });

    const error = await refusal(() => deconvertStoreToFilesystem('mp-1', '/out'));
    expect(error.code).toBe('CONFLICT');

    expect(repos.docMountPoints.update).not.toHaveBeenCalled();
    expect(adoptDiskAsSource).not.toHaveBeenCalled();
    expect(calls).toEqual(['status:deconverting', 'status:error']);
    // The person is told of the copy too, at once and on the card (L344).
    const stored = String(repos.docMountPoints.updateConversionStatus.mock.calls.at(-1)?.[2]);
    for (const told of [error.message, stored]) {
      expect(told).toContain('Ada');
      expect(told).toMatch(/nothing in the store was changed/i);
      expect(told).toMatch(/holds a copy/);
    }
    expect(stored).not.toContain('/out');
  });

  it('says that a copy was left when the owner could not be read after the files were written (L344)', async () => {
    const repos = makeRepos(makeStore());
    writable();
    jest.mocked(writeStoreToDirectory).mockImplementation(async () => {
      repos.groups.findByStorePointerRawOrThrow.mockRejectedValue(new Error('disk I/O error'));
      return { mountPointId: 'mp-1', filesWritten: 1, foldersWritten: 0, blobsWritten: 0, bytesWritten: 1, errors: [] };
    });

    await expect(deconvertStoreToFilesystem('mp-1', '/out')).rejects.toThrow(/disk I\/O error.*holds a copy/);

    expect(repos.docMountPoints.updateConversionStatus).toHaveBeenLastCalledWith(
      'mp-1', 'error', expect.stringMatching(/disk I\/O error.*holds a copy/),
    );
  });

  it('says nothing of a copy when it was refused before anything was written', async () => {
    const repos = makeRepos(makeStore());
    repos.characters.findByStorePointerRawOrThrow.mockResolvedValue({ id: 'c1', name: 'Ada' });
    expect((await refusal(() => deconvertStoreToFilesystem('mp-1', '/out'))).message).not.toMatch(/copy/);
  });

  it('changes nothing when a file could not be written', async () => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore(), calls);
    jest.mocked(writeStoreToDirectory).mockRejectedValue(
      new DeconvertIncompleteError({ errors: [{ relativePath: 'a.md', error: 'ENOSPC' }] } as never, '/out'),
    );

    const error = await refusal(() => deconvertStoreToFilesystem('mp-1', '/out'));

    expect(error.code).toBe('INCOMPLETE');
    // The store was never made folder-backed, and nothing was released.
    expect(repos.docMountPoints.update).not.toHaveBeenCalled();
    expect(adoptDiskAsSource).not.toHaveBeenCalled();
    expect(scanMountPoint).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.sweepOrphanedFiles).not.toHaveBeenCalled();
    expect(calls).toEqual(['status:deconverting', 'status:error']);
  });

  it('writes, then re-points, then scans, then releases the database copy', async () => {
    const calls: string[] = [];
    makeRepos(makeStore(), calls);
    jest.mocked(writeStoreToDirectory).mockImplementation(async () => {
      calls.push('write');
      return { mountPointId: 'mp-1', filesWritten: 2, foldersWritten: 0, blobsWritten: 0, bytesWritten: 9, errors: [] };
    });
    jest.mocked(adoptDiskAsSource).mockImplementation(async (mp) => {
      calls.push(`adopt:${mp.mountType}:${mp.basePath}`);
      return { linksAdopted: 2, linksLeft: 0, linksKeptInDatabase: 0 };
    });
    jest.mocked(scanMountPoint).mockImplementation(async (mp) => {
      calls.push(`scan:${mp.mountType}`);
      return { ...okScan };
    });

    const result = await deconvertStoreToFilesystem('mp-1', '/out');

    expect(calls).toEqual([
      'status:deconverting',
      'write',
      'update:filesystem',
      'adopt:filesystem:/out',
      'scan:filesystem',
      'sweep',
      'status:idle',
    ]);
    expect(result.mountPoint).toMatchObject({ mountType: 'filesystem', basePath: '/out', conversionStatus: 'idle' });
    expect(result.deconvertResult.filesWritten).toBe(2);
  });

  it('is done although the database copy could not be released: the daily sweep does it', async () => {
    const repos = makeRepos(makeStore());
    jest.mocked(writeStoreToDirectory).mockResolvedValue(
      { mountPointId: 'mp-1', filesWritten: 2, foldersWritten: 0, blobsWritten: 0, bytesWritten: 9, errors: [] });
    jest.mocked(adoptDiskAsSource).mockResolvedValue({ linksAdopted: 2, linksLeft: 0, linksKeptInDatabase: 0 });
    jest.mocked(scanMountPoint).mockResolvedValue({ ...okScan });
    repos.docMountFileLinks.sweepOrphanedFiles.mockRejectedValue(sqliteError('SQLITE_BUSY'));

    const result = await deconvertStoreToFilesystem('mp-1', '/out');

    expect(result.mountPoint).toMatchObject({ mountType: 'filesystem', conversionStatus: 'idle' });
  });

  it('refuses a store that is being scanned, a disabled one, and one already converting', async () => {
    for (const state of [{ scanStatus: 'scanning' }, { enabled: false }, { conversionStatus: 'converting' }] as Array<Partial<DocMountPoint>>) {
      makeRepos(makeStore(state));
      expect((await refusal(() => deconvertStoreToFilesystem('mp-1', '/out'))).code).toBe('CONFLICT');
    }
    expect(writeStoreToDirectory).not.toHaveBeenCalled();
  });

  it('refuses a folder-backed store and a bad target as INVALID', async () => {
    makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault' }));
    expect((await refusal(() => deconvertStoreToFilesystem('mp-1', '/out'))).code).toBe('INVALID');

    makeRepos(makeStore());
    jest.mocked(validateDeconvertTarget).mockRejectedValue(new Error('Target directory is not empty: /out (3 entries)'));
    const error = await refusal(() => deconvertStoreToFilesystem('mp-1', '/out'));
    expect(error.code).toBe('INVALID');
    expect(error.message).toContain('not empty');
  });

  it('claims nothing when the target is refused', async () => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore(), calls);
    jest.mocked(validateDeconvertTarget).mockRejectedValue(new Error('Target directory is not empty: /out (3 entries)'));

    expect((await refusal(() => deconvertStoreToFilesystem('mp-1', '/out'))).code).toBe('INVALID');

    expect(repos.docMountPoints.beginConversion).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect((await repos.docMountPoints.findById())?.conversionStatus).toBe('idle');
  });

  // #428: both requests pass the guard and the target check before either
  // marks the store.
  it('lets one of two deconversions that arrive together run, and refuses the other', async () => {
    const calls: string[] = [];
    makeRepos(makeStore(), calls);
    jest.mocked(writeStoreToDirectory).mockImplementation(async () => {
      calls.push('write');
      await new Promise((resolve) => setImmediate(resolve));
      return { mountPointId: 'mp-1', filesWritten: 1, foldersWritten: 0, blobsWritten: 0, bytesWritten: 1, errors: [] };
    });
    jest.mocked(adoptDiskAsSource).mockResolvedValue({ linksAdopted: 1, linksLeft: 0, linksKeptInDatabase: 0 });

    const outcomes = await Promise.allSettled([
      deconvertStoreToFilesystem('mp-1', '/out'),
      deconvertStoreToFilesystem('mp-1', '/out'),
    ]);

    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toBeInstanceOf(StoreAdminError);
    expect(refused[0].reason.code).toBe('CONFLICT');
    expect(calls.filter((c) => c === 'write')).toHaveLength(1);
    expect(calls.filter((c) => c === 'status:deconverting')).toHaveLength(1);
    // The refused request did not mark the running one as failed.
    expect(calls).not.toContain('status:error');
  });

  it('may be tried again after an earlier attempt ended in error', async () => {
    makeRepos(makeStore({ conversionStatus: 'error' }));
    jest.mocked(writeStoreToDirectory).mockResolvedValue({ mountPointId: 'mp-1', filesWritten: 0, foldersWritten: 0, blobsWritten: 0, bytesWritten: 0, errors: [] });
    jest.mocked(adoptDiskAsSource).mockResolvedValue({ linksAdopted: 0, linksLeft: 0, linksKeptInDatabase: 0 });

    await expect(deconvertStoreToFilesystem('mp-1', '/out')).resolves.toBeDefined();
  });
});

describe('convertStoreToDatabase', () => {
  it('refuses a store that is being scanned', async () => {
    makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault', scanStatus: 'scanning' }));

    expect((await refusal(() => convertStoreToDatabase('mp-1'))).code).toBe('CONFLICT');
    expect(convertMountPointToDatabase).not.toHaveBeenCalled();
  });

  it('refuses a store that is already database-backed', async () => {
    makeRepos(makeStore());
    expect((await refusal(() => convertStoreToDatabase('mp-1'))).code).toBe('INVALID');
  });

  it('makes the store database-backed once its files are in', async () => {
    const calls: string[] = [];
    makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault' }), calls);
    jest.mocked(convertMountPointToDatabase).mockResolvedValue({
      mountPointId: 'mp-1', filesMigrated: 1, filesAlreadyInDatabase: 0, documentsWritten: 1, blobsWritten: 0, filesSkipped: 0, leftBesideUploads: [], errors: [],
    });

    const result = await convertStoreToDatabase('mp-1');

    expect(calls).toEqual(['status:converting', 'update:database', 'status:idle']);
    expect(result.previousBasePath).toBe('/vault');
    expect(result.mountPoint).toMatchObject({ mountType: 'database', basePath: '' });
  });

  // #428: both requests read an idle store before either marks it.
  it('lets one of two conversions that arrive together run, and refuses the other', async () => {
    const calls: string[] = [];
    makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault' }), calls);
    jest.mocked(convertMountPointToDatabase).mockImplementation(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      return { mountPointId: 'mp-1', filesMigrated: 1, filesAlreadyInDatabase: 0, documentsWritten: 1, blobsWritten: 0, filesSkipped: 0, leftBesideUploads: [], errors: [] };
    });

    const outcomes = await Promise.allSettled([convertStoreToDatabase('mp-1'), convertStoreToDatabase('mp-1')]);

    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toBeInstanceOf(StoreAdminError);
    expect(refused[0].reason.code).toBe('CONFLICT');
    expect(refused[0].reason.message).toContain('already in progress');
    expect(convertMountPointToDatabase).toHaveBeenCalledTimes(1);
    // The refused request left the winner's claim alone.
    expect(calls).toEqual(['status:converting', 'update:database', 'status:idle']);
  });

  it('records the failure and releases the claim when the conversion throws', async () => {
    const calls: string[] = [];
    const repos = makeRepos(makeStore({ mountType: 'filesystem', basePath: '/vault' }), calls);
    jest.mocked(convertMountPointToDatabase).mockRejectedValue(new Error('no room'));

    await expect(convertStoreToDatabase('mp-1')).rejects.toThrow('no room');

    expect(calls).toEqual(['status:converting', 'status:error']);
    expect((await repos.docMountPoints.findById())?.conversionStatus).toBe('error');
  });
});

describe('settleInterruptedStoreWork', () => {
  it('turns a conversion left running into an error the operator can read', async () => {
    const repos = makeRepos(makeStore({ conversionStatus: 'deconverting' }));

    expect(await settleInterruptedStoreWork()).toBe(1);
    expect(repos.docMountPoints.updateConversionStatus).toHaveBeenCalledWith(
      'mp-1',
      'error',
      expect.stringContaining('stopped while this store was being converted'),
    );
  });

  it('returns a scan left running to idle', async () => {
    const repos = makeRepos(makeStore({ scanStatus: 'scanning' }));

    expect(await settleInterruptedStoreWork()).toBe(1);
    expect(repos.docMountPoints.updateScanStatus).toHaveBeenCalledWith('mp-1', 'idle');
    expect(repos.docMountPoints.updateConversionStatus).not.toHaveBeenCalled();
  });

  it('leaves a settled store alone, including one whose last conversion failed', async () => {
    const repos = makeRepos(makeStore({ conversionStatus: 'error' }));

    expect(await settleInterruptedStoreWork()).toBe(0);
    expect(repos.docMountPoints.updateConversionStatus).not.toHaveBeenCalled();
    expect(repos.docMountPoints.updateScanStatus).not.toHaveBeenCalled();
  });
});
