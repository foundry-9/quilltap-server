/**
 * One sync per store per process, whichever bundle copy starts it
 * (docs/developer/features/complete/refactor-4-17-layering.md §5.4, §7).
 *
 * Next evaluates `sync/index.ts` once per bundle. With a plain module-level
 * set of stores in flight, a second run started through another copy saw an
 * empty set and interleaved its compare-and-swaps with the first. These tests
 * load the module twice, as two bundles would.
 */

import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { SyncOptions } from '@/lib/mount-index/sync/types';

jest.mock('@/lib/logger', () => {
  const quiet = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...quiet, child: () => quiet } };
});

const mockTargetExists = jest.fn();
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => ({}) }));
jest.mock('@/lib/mount-index/character-vault', () => ({
  getArchivedCharacterVaultMountPointIds: async () => [],
}));
jest.mock('@/lib/mount-index/persistent-target', () => ({
  checkPersistentTarget: async () => ({ persistent: true }),
}));
jest.mock('@/lib/mount-index/sync/apply-disk', () => ({
  applyDiskAction: jest.fn(),
  birthtimeIsSettable: () => true,
  ensureTargetDirectory: jest.fn(),
  readDiskFile: jest.fn(),
  targetExists: (...args: unknown[]) => mockTargetExists(...args),
}));
jest.mock('@/lib/mount-index/sync/apply-store', () => ({ applyStoreAction: jest.fn(), readStoreBytes: jest.fn() }));
jest.mock('@/lib/mount-index/sync/manifest', () => ({
  baseFromManifest: () => new Map(),
  readManifest: async () => null,
  writeManifest: jest.fn(),
}));
jest.mock('@/lib/mount-index/sync/planner', () => ({ ...jest.requireActual('@/lib/mount-index/sync/planner'), planSync: () => ({ actions: [], warnings: [] }) }));
jest.mock('@/lib/mount-index/sync/walk-disk', () => ({
  walkDisk: async () => ({ entries: new Map(), warnings: [], orphanSidecars: [], unreadable: [], collisions: [], notSynced: [], ignored: [] }),
}));
jest.mock('@/lib/mount-index/sync/walk-store', () => ({
  walkStore: async () => ({ entries: new Map(), warnings: [], reservedPaths: [], collisions: [], ignored: [] }),
}));

type SyncModule = typeof import('@/lib/mount-index/sync');

/** A fresh copy of the module, as a second bundle would evaluate it. */
function freshCopy(): SyncModule {
  let loaded: SyncModule | undefined;
  jest.isolateModules(() => {
    loaded = require('@/lib/mount-index/sync') as SyncModule;
  });
  return loaded as SyncModule;
}

const store = { id: 'store-1', name: 'Lore', mountType: 'database', enabled: true, conversionStatus: 'idle', scanStatus: 'idle', storeType: 'documents', excludePatterns: [], basePath: '' } as unknown as DocMountPoint;

const options: SyncOptions = {
  targetPath: '/tmp/qt-sync-process-wide',
  dryRun: true,
  direction: 'both',
  prefer: 'newer',
  propagateDeletes: true,
  useManifest: false,
};

describe('syncMountPoint across bundle copies', () => {
  beforeEach(() => {
    mockTargetExists.mockReset();
    mockTargetExists.mockResolvedValue(true);
  });

  it('refuses a run through one copy while a run through the other is in flight, then frees the slot', async () => {
    const cliCopy = freshCopy();
    const routeCopy = freshCopy();

    let release!: () => void;
    mockTargetExists.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      release = () => resolve(true);
    }));
    const first = cliCopy.syncMountPoint(store, options);
    await new Promise((resolve) => setImmediate(resolve));

    await expect(routeCopy.syncMountPoint(store, options)).rejects.toMatchObject({ code: 'SYNC_IN_PROGRESS' });

    release();
    await first;
    await expect(routeCopy.syncMountPoint(store, options)).resolves.toBeDefined();
  });
});
