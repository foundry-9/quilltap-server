import { syncMountPoint, SyncRefusedError } from '@/lib/mount-index/sync';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { SyncAction, SyncEntry, SyncOptions } from '@/lib/mount-index/sync/types';
import { StoreRaceError } from '@/lib/mount-index/sync/apply-store';
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories';

jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/mount-index/character-vault', () => ({
  getArchivedCharacterVaultMountPointIds: jest.fn().mockResolvedValue([]),
}));
jest.mock('@/lib/mount-index/sync/apply-disk', () => ({
  applyDiskAction: jest.fn(),
  birthtimeIsSettable: jest.fn().mockReturnValue(true),
  ensureTargetDirectory: jest.fn(),
  readDiskFile: jest.fn(),
  targetExists: jest.fn(),
}));
jest.mock('@/lib/mount-index/sync/apply-store', () => {
  const actual = jest.requireActual('@/lib/mount-index/sync/apply-store');
  return { ...actual, applyStoreAction: jest.fn(), readStoreBytes: jest.fn() };
});
jest.mock('@/lib/mount-index/sync/manifest', () => ({
  baseFromManifest: jest.fn().mockReturnValue(new Map()),
  readManifest: jest.fn().mockResolvedValue(null),
  writeManifest: jest.fn(),
}));
jest.mock('@/lib/mount-index/sync/planner', () => ({ ...jest.requireActual('@/lib/mount-index/sync/planner'), planSync: jest.fn() }));
jest.mock('@/lib/mount-index/sync/walk-disk', () => ({ walkDisk: jest.fn() }));
jest.mock('@/lib/mount-index/sync/walk-store', () => ({ walkStore: jest.fn() }));

const applyDisk = jest.requireMock('@/lib/mount-index/sync/apply-disk');
const applyStore = jest.requireMock('@/lib/mount-index/sync/apply-store');
const manifest = jest.requireMock('@/lib/mount-index/sync/manifest');
const planSync = jest.requireMock('@/lib/mount-index/sync/planner').planSync as jest.Mock;
const walkDisk = jest.requireMock('@/lib/mount-index/sync/walk-disk').walkDisk as jest.Mock;
const walkStore = jest.requireMock('@/lib/mount-index/sync/walk-store').walkStore as jest.Mock;
const archived = jest.requireMock('@/lib/mount-index/character-vault')
  .getArchivedCharacterVaultMountPointIds as jest.Mock;

const mp = (over: Partial<DocMountPoint> = {}): DocMountPoint =>
  ({
    id: 'mp-1', name: 'Lore', mountType: 'database', enabled: true, conversionStatus: 'idle',
    scanStatus: 'idle', storeType: 'documents', excludePatterns: ['*.log'], basePath: '',
    ...over,
  }) as DocMountPoint;

const opts = (over: Partial<SyncOptions> = {}): SyncOptions => ({
  targetPath: '/tmp/qt-sync-target',
  dryRun: false,
  direction: 'both',
  prefer: 'newer',
  propagateDeletes: true,
  useManifest: true,
  ...over,
});

const file = (relativePath: string, sha256: string, extra: Partial<SyncEntry> = {}): SyncEntry => ({
  relativePath, kind: 'file', sha256, lastModified: 'LM', createdAt: null, ...extra,
});

describe('syncMountPoint', () => {
  let repos: FakeRepositories;

  beforeEach(() => {
    jest.clearAllMocks();
    // The writers' guard reads the store's row before the first change.
    repos = useFakeRepositories({ docMountPoints: { findById: async () => mp() } });
    archived.mockResolvedValue([]);
    applyDisk.birthtimeIsSettable.mockReturnValue(true);
    manifest.readManifest.mockResolvedValue(null);
    manifest.baseFromManifest.mockReturnValue(new Map());
    walkStore.mockResolvedValue({ entries: new Map(), warnings: [], reservedPaths: [], collisions: [], ignored: [] });
    walkDisk.mockResolvedValue({ entries: new Map(), warnings: [], orphanSidecars: [], unreadable: [], collisions: [], notSynced: [], ignored: [] });
    planSync.mockReturnValue({ actions: [], warnings: [] });
  });

  describe('guards', () => {
    it.each([
      [{ mountType: 'filesystem' }, 'NOT_DATABASE_BACKED'],
      [{ conversionStatus: 'converting' }, 'CONVERSION_IN_PROGRESS'],
      [{ conversionStatus: 'deconverting' }, 'CONVERSION_IN_PROGRESS'],
      [{ enabled: false, conversionStatus: 'deconverting' }, 'CONVERSION_IN_PROGRESS'],
      [{ enabled: false }, 'STORE_DISABLED'],
      [{ enabled: false, storeType: 'character' }, 'STORE_DISABLED'],
      [{ scanStatus: 'scanning' }, 'SCAN_IN_PROGRESS'],
    ])('refuses %j with %s', async (over, code) => {
      const err = await syncMountPoint(mp(over as Partial<DocMountPoint>), opts()).catch(e => e);
      expect(err).toBeInstanceOf(SyncRefusedError);
      expect(err.code).toBe(code);
      expect(walkStore).not.toHaveBeenCalled();
    });

    it('refuses an archived character vault but syncs a live one', async () => {
      archived.mockResolvedValue(['mp-1']);
      await expect(syncMountPoint(mp({ storeType: 'character' }), opts())).rejects.toMatchObject({
        code: 'CHARACTER_ARCHIVED',
      });

      archived.mockResolvedValue(['other']);
      await expect(syncMountPoint(mp({ storeType: 'character' }), opts())).resolves.toBeDefined();
      expect(planSync).toHaveBeenCalledWith(expect.objectContaining({ isCharacterVault: true }));
    });

    it('refuses a concurrent run on the same store, then frees the slot', async () => {
      let release!: () => void;
      applyDisk.ensureTargetDirectory.mockImplementationOnce(
        () => new Promise<void>(res => { release = res; })
      );
      const first = syncMountPoint(mp(), opts());
      await new Promise(r => setImmediate(r));

      await expect(syncMountPoint(mp(), opts())).rejects.toMatchObject({ code: 'SYNC_IN_PROGRESS' });
      release();
      await first;
      await expect(syncMountPoint(mp(), opts())).resolves.toBeDefined();
    });

    it('frees the slot when a run throws', async () => {
      walkStore.mockRejectedValueOnce(new Error('boom'));
      await expect(syncMountPoint(mp(), opts())).rejects.toThrow('boom');
      walkStore.mockResolvedValue({ entries: new Map(), warnings: [], reservedPaths: [], collisions: [], ignored: [] });
      await expect(syncMountPoint(mp(), opts())).resolves.toBeDefined();
    });
  });

  describe('dry run', () => {
    it('plans but applies nothing, creates no directory, writes no manifest', async () => {
      applyDisk.targetExists.mockResolvedValue(false);
      planSync.mockReturnValue({
        actions: [{ kind: 'create', side: 'disk', relativePath: 'a.md', entryKind: 'file', outcome: 'planned' }],
        warnings: ['plan warning'],
      });

      const report = await syncMountPoint(mp(), opts({ dryRun: true }));

      expect(applyDisk.ensureTargetDirectory).not.toHaveBeenCalled();
      expect(applyDisk.applyDiskAction).not.toHaveBeenCalled();
      expect(applyStore.applyStoreAction).not.toHaveBeenCalled();
      expect(manifest.writeManifest).not.toHaveBeenCalled();
      expect(report.dryRun).toBe(true);
      expect(report.warnings).toEqual([
        expect.stringMatching(/does not exist yet; a real run would create it/),
        'plan warning',
      ]);
      expect(report.summary.created).toBe(1);
    });

    it('is quiet about an existing target', async () => {
      applyDisk.targetExists.mockResolvedValue(true);
      const report = await syncMountPoint(mp(), opts({ dryRun: true }));
      expect(report.warnings).toEqual([]);
    });
  });

  describe('real run', () => {
    it('applies store->disk and disk->store actions, reading bytes from the correct side', async () => {
      const toDisk: SyncAction = { kind: 'create', side: 'disk', relativePath: 'a.md', entryKind: 'file' };
      const toStore: SyncAction = { kind: 'modify', side: 'store', relativePath: 'b.md', entryKind: 'file', expectedStoreSha256: 's' };
      const touch: SyncAction = { kind: 'touch', side: 'store', relativePath: 'c.md', entryKind: 'file', linkId: 'l' };
      planSync.mockReturnValue({ actions: [toDisk, toStore, touch], warnings: [] });
      const fromStore = Buffer.from('from-store');
      const fromDisk = Buffer.from('from-disk');
      applyStore.readStoreBytes.mockResolvedValue(fromStore);
      applyDisk.readDiskFile.mockResolvedValue(fromDisk);

      const report = await syncMountPoint(mp(), opts());

      expect(applyDisk.ensureTargetDirectory).toHaveBeenCalledWith('/tmp/qt-sync-target');
      expect(applyStore.readStoreBytes).toHaveBeenCalledWith('mp-1', 'a.md');
      expect(applyDisk.applyDiskAction).toHaveBeenCalledWith('/tmp/qt-sync-target', toDisk, fromStore);
      expect(applyDisk.readDiskFile).toHaveBeenCalledWith('/tmp/qt-sync-target', 'b.md');
      expect(applyStore.applyStoreAction).toHaveBeenCalledWith('mp-1', toStore, fromDisk);
      expect(applyStore.applyStoreAction).toHaveBeenCalledWith('mp-1', touch, null);
      expect([toDisk, toStore, touch].map(a => a.outcome)).toEqual(['applied', 'applied', 'applied']);
      expect(report.summary).toMatchObject({ created: 1, modified: 1, touched: 1, failed: 0 });
      expect(walkDisk).toHaveBeenCalledWith('/tmp/qt-sync-target', ['*.log']);
    });

    it('does not apply conflicts/skips, and surfaces reserved store paths as skipped conflicts', async () => {
      walkStore.mockResolvedValue({ entries: new Map(), warnings: ['sw'], reservedPaths: ['p.png.description.md'], collisions: [], ignored: [] });
      walkDisk.mockResolvedValue({ entries: new Map(), warnings: ['dw'], orphanSidecars: [], unreadable: [], collisions: [], notSynced: [], ignored: [] });
      const conflict: SyncAction = { kind: 'conflict', side: null, relativePath: 'x.md', entryKind: 'file' };
      planSync.mockReturnValue({ actions: [conflict], warnings: ['pw'] });

      const report = await syncMountPoint(mp(), opts());

      expect(report.actions[0]).toMatchObject({
        kind: 'conflict', side: null, relativePath: 'p.png.description.md', outcome: 'skipped',
      });
      expect(report.actions[1]).toBe(conflict);
      expect(applyStore.applyStoreAction).not.toHaveBeenCalled();
      expect(applyDisk.applyDiskAction).not.toHaveBeenCalled();
      expect(report.summary.conflicts).toBe(2);
      expect(report.warnings).toEqual(['sw', 'dw', 'pw']);
    });

    it('records a store race as a failed action, keeps going, and counts it', async () => {
      const racy: SyncAction = { kind: 'modify', side: 'store', relativePath: 'r.md', entryKind: 'file', expectedStoreSha256: 'old' };
      const fine: SyncAction = { kind: 'create', side: 'store', relativePath: 'ok.md', entryKind: 'file' };
      planSync.mockReturnValue({ actions: [racy, fine], warnings: [] });
      applyDisk.readDiskFile.mockResolvedValue(Buffer.from('x'));
      applyStore.applyStoreAction
        .mockRejectedValueOnce(new StoreRaceError('r.md', 'old', 'new'))
        .mockResolvedValueOnce(undefined);

      const report = await syncMountPoint(mp(), opts());

      expect(racy.outcome).toBe('failed');
      expect(racy.error).toMatch(/r\.md changed in the store/);
      expect(fine.outcome).toBe('applied');
      expect(report.summary.failed).toBe(1);
      expect(report.summary.created).toBe(1);
      expect(report.summary.modified).toBe(0);
      expect(report.warnings).toEqual([expect.stringMatching(/^modify store r\.md: r\.md changed in the store/)]);
    });

    it('changes nothing when the store row cannot be read again before the first change', async () => {
      planSync.mockReturnValue({ actions: [{ kind: 'mkdir', side: 'disk', relativePath: 'a', entryKind: 'folder' }], warnings: [] });
      repos.failReads('docMountPoints', 'findById');
      await expect(syncMountPoint(mp(), opts())).rejects.toMatchObject({ code: 'READ_FAILED' });
      expect(applyDisk.applyDiskAction).not.toHaveBeenCalled();
      expect(manifest.writeManifest).not.toHaveBeenCalled();
    });

    it('fails a store->disk copy whose store bytes have vanished', async () => {
      const a: SyncAction = { kind: 'create', side: 'disk', relativePath: 'gone.md', entryKind: 'file' };
      planSync.mockReturnValue({ actions: [a], warnings: [] });
      applyStore.readStoreBytes.mockResolvedValue(null);

      await syncMountPoint(mp(), opts());

      expect(a.outcome).toBe('failed');
      expect(a.error).toBe('The store has no content at gone.md');
      expect(applyDisk.applyDiskAction).not.toHaveBeenCalled();
    });

    it('fails an action when reading the disk throws a non-Error', async () => {
      const a: SyncAction = { kind: 'create', side: 'store', relativePath: 'a.md', entryKind: 'file' };
      planSync.mockReturnValue({ actions: [a], warnings: [] });
      applyDisk.readDiskFile.mockRejectedValue('nope');
      await syncMountPoint(mp(), opts());
      expect(a.error).toBe('nope');
    });

    it('warns when creation dates cannot be set on disk', async () => {
      applyDisk.birthtimeIsSettable.mockReturnValue(false);
      planSync.mockReturnValue({
        actions: [{ kind: 'touch', side: 'disk', relativePath: 'a.md', entryKind: 'file', createdAt: '2020-01-01T00:00:00.000Z' }],
        warnings: [],
      });
      const report = await syncMountPoint(mp(), opts());
      expect(report.warnings.some(w => w.includes('Creation dates are not settable'))).toBe(true);
    });
  });

  describe('manifest', () => {
    it('is neither read nor written when useManifest is false', async () => {
      await syncMountPoint(mp(), opts({ useManifest: false }));
      expect(manifest.readManifest).not.toHaveBeenCalled();
      expect(manifest.writeManifest).not.toHaveBeenCalled();
      expect(manifest.baseFromManifest).toHaveBeenCalledWith(null);
    });

    it('records only entries both sides agree on, re-walking after the apply', async () => {
      const store = new Map<string, SyncEntry>([
        ['same.md', file('Same.md', 'h1', { description: '' })],
        ['differs.md', file('differs.md', 'h2')],
        ['storeonly.md', file('storeonly.md', 'h3')],
        ['dir', { relativePath: 'dir', kind: 'folder', lastModified: 'LM', createdAt: 'CA' }],
        ['pic.png', file('pic.png', 'h4', { description: 'cap', descriptionUpdatedAt: 'DU' })],
      ]);
      const disk = new Map<string, SyncEntry>([
        ['same.md', file('Same.md', 'h1')],
        ['differs.md', file('differs.md', 'XX')],
        ['dir', { relativePath: 'dir', kind: 'folder', lastModified: 'LM', createdAt: null }],
        ['pic.png', file('pic.png', 'h4', { description: 'cap' })],
        ['diskonly.md', file('diskonly.md', 'h5')],
      ]);
      walkStore.mockResolvedValue({ entries: store, warnings: [], reservedPaths: [], collisions: [], ignored: [] });
      walkDisk.mockResolvedValue({ entries: disk, warnings: [], orphanSidecars: [], unreadable: [], collisions: [], notSynced: [], ignored: [] });

      await syncMountPoint(mp(), opts());

      // once for planning, once for the manifest
      expect(walkStore).toHaveBeenCalledTimes(2);
      expect(walkDisk).toHaveBeenCalledTimes(2);
      expect(manifest.readManifest).toHaveBeenCalledWith('/tmp/qt-sync-target', 'mp-1', expect.any(Array));

      const [target, written] = manifest.writeManifest.mock.calls[0];
      expect(target).toBe('/tmp/qt-sync-target');
      expect(written).toMatchObject({ version: 1, storeId: 'mp-1', storeName: 'Lore' });
      expect(Object.keys(written.entries).sort()).toEqual(['Same.md', 'dir', 'pic.png']);
      expect(written.entries['dir']).toEqual({ kind: 'folder', createdAt: 'CA' });
      expect(written.entries['Same.md']).toEqual({
        kind: 'file', sha256: 'h1', lastModified: 'LM', createdAt: null,
      });
      expect(written.entries['pic.png']).toMatchObject({
        kind: 'file',
        descriptionSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        descriptionUpdatedAt: 'DU',
      });
    });
  });

  describe('the record of a path only one side has', () => {
    const entry = (sha256: string) => ({ kind: 'file' as const, sha256 });
    const folder = (relativePath: string): SyncEntry => ({ relativePath, kind: 'folder', lastModified: 'LM', createdAt: null });
    const recordedAfter = async (store: SyncEntry[], disk: SyncEntry[], previous: Record<string, unknown>) => {
      const byKey = (list: SyncEntry[]) => new Map(list.map(e => [e.relativePath.toLowerCase(), e]));
      walkStore.mockResolvedValue({ entries: byKey(store), warnings: [], reservedPaths: [], collisions: [], ignored: [] });
      walkDisk.mockResolvedValue({ entries: byKey(disk), warnings: [], orphanSidecars: [], unreadable: [], collisions: [], notSynced: [], ignored: [] });
      manifest.readManifest.mockResolvedValue({ version: 1, storeId: 'mp-1', storeName: 'Lore', lastSyncAt: 'T', entries: previous });
      manifest.baseFromManifest.mockImplementation(jest.requireActual('@/lib/mount-index/sync/manifest').baseFromManifest);
      await syncMountPoint(mp(), opts());
      return manifest.writeManifest.mock.calls[0][1].entries;
    };

    it('is kept when there was one, and not made up when there was none', async () => {
      const entries = await recordedAfter(
        [file('Undeleted-in-store.md', 'h1'), file('new-in-store.md', 'h2')],
        [file('undeleted-on-disk.md', 'h3'), file('new-on-disk.md', 'h4')],
        { 'Undeleted-in-store.md': entry('h1'), 'undeleted-on-disk.md': entry('h3'), 'gone-from-both.md': entry('h5') },
      );
      expect(entries).toEqual({ 'Undeleted-in-store.md': entry('h1'), 'undeleted-on-disk.md': entry('h3') });
    });

    it.each(['store', 'disk'])('is dropped beneath a folder in the %s where the other side has a file', async (side) => {
      const tree = [folder('maps'), file('maps/coast.md', 'h1')];
      const clash = [file('maps', 'h2')];
      const entries = await recordedAfter(
        side === 'store' ? tree : clash,
        side === 'store' ? clash : tree,
        { maps: { kind: 'folder' }, 'maps/coast.md': entry('h1') },
      );
      expect(entries).toEqual({});
    });
  });

  describe('what the disk walk could not take', () => {
    it('reports two names that differ only by case as a conflict, and keeps their record', async () => {
      walkDisk.mockResolvedValue({ entries: new Map(), warnings: [], orphanSidecars: [], unreadable: [], collisions: ['notes.md'], notSynced: [], ignored: [] });
      const kept = { kind: 'file' as const, sha256: 'h1' };
      manifest.readManifest.mockResolvedValue({ version: 1, storeId: 'mp-1', storeName: 'Lore', lastSyncAt: 'T', entries: { 'Notes.md': kept, 'gone.md': kept } });

      const report = await syncMountPoint(mp(), opts());

      expect(report.actions).toEqual([expect.objectContaining({ kind: 'conflict', side: null, relativePath: 'notes.md' })]);
      expect(report.summary.conflicts).toBe(1);
      expect(planSync.mock.calls[0][0].held.covers('Notes.md')).toBe(true);
      expect(manifest.writeManifest.mock.calls[0][1].entries).toEqual({ 'Notes.md': kept });
    });
  });

  describe('two names in the store the sync cannot tell apart', () => {
    it('are reported as a conflict and held on both sides, and their record is kept', async () => {
      walkStore.mockResolvedValue({
        entries: new Map([['café.md', file('Café.md', 'h2')]]), warnings: [], reservedPaths: [], ignored: [],
        collisions: [{ relativePath: 'CAFÉ.md', kind: 'file', twin: { relativePath: 'Café.md', kind: 'file' } }],
      });
      const kept = { kind: 'file' as const, sha256: 'h1' };
      manifest.readManifest.mockResolvedValue({ version: 1, storeId: 'mp-1', storeName: 'Lore', lastSyncAt: 'T', entries: { 'Café.md': kept, 'gone.md': kept } });

      const report = await syncMountPoint(mp(), opts());

      expect(report.actions).toEqual([
        expect.objectContaining({ kind: 'conflict', side: null, relativePath: 'CAFÉ.md', entryKind: 'file', outcome: 'skipped', reason: expect.stringContaining('Café.md') }),
      ]);
      expect(report.summary.conflicts).toBe(1);
      const input = planSync.mock.calls[0][0];
      expect(input.held.covers('Café.md')).toBe(true);
      expect(applyStore.applyStoreAction).not.toHaveBeenCalled();
      expect(applyDisk.applyDiskAction).not.toHaveBeenCalled();
      expect(manifest.writeManifest.mock.calls[0][1].entries).toEqual({ 'Café.md': kept });
    });
  });

  describe('summary', () => {
    it('buckets every action kind', async () => {
      const mk = (kind: SyncAction['kind'], side: SyncAction['side'] = null): SyncAction =>
        ({ kind, side, relativePath: kind, entryKind: 'file' });
      planSync.mockReturnValue({
        actions: [mk('mkdir', 'disk'), mk('rmdir', 'disk'), mk('delete', 'disk'), mk('describe', 'store'), mk('skip')],
        warnings: [],
      });
      const report = await syncMountPoint(mp(), opts({ dryRun: true }));
      expect(report.summary).toEqual({
        created: 1, modified: 0, deleted: 2, touched: 0, described: 1, conflicts: 0, skipped: 1, failed: 0,
      });
    });
  });
});
