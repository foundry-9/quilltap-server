/**
 * A backup made before 5.0.2 can hold a file or a folder whose folder row is
 * gone (#1110). The migration that repairs those has run here already, as on
 * every new instance, so the restore files them itself, and bringing back an
 * archived character finds a subfolder its parent (#1118).
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/plugins/provider-validation');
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
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));
// The real repair, which one test makes fail.
jest.mock('@/migrations/lib/missing-folder-refs', () => {
  const actual = jest.requireActual('@/migrations/lib/missing-folder-refs');
  return { ...actual, repairMissingFolderRefs: jest.fn(actual.repairMissingFolderRefs) };
});

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import type { RestoreOptions } from '@/lib/backup/types';
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { isMigrationRecordedIn } from '@/migrations/lib/ledger-read';
import { repairMissingFolderRefs } from '@/migrations/lib/missing-folder-refs';

const GONE = '99999999-9999-4999-8999-999999999999';
const CHANGED = '2025-01-02T03:04:05.000Z';

let instance: RealInstance;
const repos = () => getRepositories();
const db = () => getRawMountIndexDatabase()!;

interface FolderRow { id: string; parentId: string | null; path: string; updatedAt: string }
interface LinkRow { id: string; folderId: string | null; relativePath: string; updatedAt: string }
const foldersOf = (mountPointId: string) =>
  db().prepare('SELECT id, parentId, path, updatedAt FROM doc_mount_folders WHERE mountPointId = ? ORDER BY path').all(mountPointId) as FolderRow[];
const linksOf = (mountPointId: string) =>
  db().prepare('SELECT id, folderId, relativePath, updatedAt FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY relativePath').all(mountPointId) as LinkRow[];
const linkAt = (mountPointId: string, relativePath: string) => linksOf(mountPointId).find((one) => one.relativePath === relativePath)!;

/** Every folder reference in the instance names a folder row. */
function expectNothingMissing() {
  expect(db().prepare('SELECT path FROM doc_mount_folders WHERE parentId IS NOT NULL AND parentId NOT IN (SELECT id FROM doc_mount_folders)').all()).toEqual([]);
  expect(db().prepare('SELECT relativePath FROM doc_mount_file_links WHERE folderId IS NOT NULL AND folderId NOT IN (SELECT id FROM doc_mount_folders)').all()).toEqual([]);
}

async function createStore(name: string): Promise<string> {
  const { id } = await repos().docMountPoints.create({
    name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  return id;
}
const put = (mountPointId: string, relativePath: string) =>
  storeMountFile({ mountPointId, relativePath, data: Buffer.from(`Notes on ${relativePath}.`), originalMimeType: 'text/markdown', enqueueEmbedding: false });
const dateRows = (mountPointId: string) => {
  db().prepare('UPDATE doc_mount_folders SET updatedAt = ? WHERE mountPointId = ?').run(CHANGED, mountPointId);
  db().prepare('UPDATE doc_mount_file_links SET updatedAt = ? WHERE mountPointId = ?').run(CHANGED, mountPointId);
};

/** The stores as an older version left them. */
async function oldStores(prefix: string) {
  // `Archive/harbor.md`, and no `Archive` folder row.
  const lost = await createStore(`${prefix} Lost`);
  await put(lost, 'Archive/harbor.md');
  db().prepare('DELETE FROM doc_mount_folders WHERE mountPointId = ?').run(lost);
  db().prepare('UPDATE doc_mount_file_links SET folderId = ? WHERE mountPointId = ?').run(GONE, lost);
  // The same, with `Archive` made again since.
  const remade = await createStore(`${prefix} Remade`);
  await put(remade, 'Archive/harbor.md');
  db().prepare('UPDATE doc_mount_file_links SET folderId = ? WHERE mountPointId = ?').run(GONE, remade);
  // A subfolder whose parent is gone, beside the parent made again.
  const nested = await createStore(`${prefix} Nested`);
  await put(nested, 'Archive/old/pier.md');
  db().prepare(`UPDATE doc_mount_folders SET parentId = ? WHERE mountPointId = ? AND path = 'Archive/old'`).run(GONE, nested);
  // Nothing wrong with this one.
  const sound = await createStore(`${prefix} Sound`);
  await put(sound, 'Letters/1921/quay.md');
  await put(sound, 'readme.md');
  const stores = { lost, remade, nested, sound };
  Object.values(stores).forEach(dateRows);
  return stores;
}

function expectFiled({ lost, remade, nested, sound }: Record<'lost' | 'remade' | 'nested' | 'sound', string>) {
  for (const store of [lost, remade]) {
    const folders = foldersOf(store);
    expect(folders).toEqual([expect.objectContaining({ path: 'Archive', parentId: null })]);
    expect(linkAt(store, 'Archive/harbor.md')).toMatchObject({ folderId: folders[0].id, updatedAt: CHANGED });
  }
  const [archive, old, ...more] = foldersOf(nested);
  expect(more).toEqual([]);
  expect(archive).toMatchObject({ path: 'Archive', parentId: null });
  expect(old).toMatchObject({ path: 'Archive/old', parentId: archive.id, updatedAt: CHANGED });
  expect(linkAt(nested, 'Archive/old/pier.md')).toMatchObject({ folderId: old.id, updatedAt: CHANGED });
  const [letters, year, ...others] = foldersOf(sound);
  expect(others).toEqual([]);
  expect(letters).toMatchObject({ path: 'Letters', parentId: null, updatedAt: CHANGED });
  expect(year).toMatchObject({ path: 'Letters/1921', parentId: letters.id, updatedAt: CHANGED });
  expect(linkAt(sound, 'Letters/1921/quay.md')).toMatchObject({ folderId: year.id, updatedAt: CHANGED });
  expect(linkAt(sound, 'readme.md')).toMatchObject({ folderId: null, updatedAt: CHANGED });
  expectNothingMissing();
}

async function withBackup(run: (restoreIt: (mode: RestoreOptions['mode']) => ReturnType<typeof restore>) => Promise<void>) {
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  try {
    await run((mode) => restore(zipPath, { mode }));
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}

const folderWarnings = (warnings: string[]) => warnings.filter((warning) => /whose folder|name a folder/.test(warning));

beforeAll(async () => { instance = await startRealInstance('missing-folder-refs'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('a restore files them by path in both modes, dates unchanged', async () => {
  expect(isMigrationRecordedIn(getRawDatabase()!, 'repair-doc-mount-missing-folder-refs-v1')).toBe(true);
  const stores = await oldStores('Harbour');
  const archiveId = foldersOf(stores.remade)[0].id;
  const soundBefore = [foldersOf(stores.sound), linksOf(stores.sound)];

  await withBackup(async (restoreIt) => {
    // In their place.
    const replaced = await restoreIt('replace');
    expect(folderWarnings(replaced.warnings)).toEqual([]);
    expectFiled(stores);
    expect(foldersOf(stores.remade)[0].id).toBe(archiveId);
    expect([foldersOf(stores.sound), linksOf(stores.sound)]).toEqual(soundBefore);

    // Beside them.
    const added = await restoreIt('new-account');
    expect(folderWarnings(added.warnings)).toEqual([]);
    const all = await repos().docMountPoints.findAll();
    const copyOf = (key: string, id: string) => all.find((one) => one.id !== id && one.name.startsWith(`Harbour ${key}`))!.id;
    expectFiled({
      lost: copyOf('Lost', stores.lost), remade: copyOf('Remade', stores.remade),
      nested: copyOf('Nested', stores.nested), sound: copyOf('Sound', stores.sound),
    });
  });
}, 240_000);

it('a repair that fails is a warning, and the restore goes on', async () => {
  const { lost } = await oldStores('Quay');
  await withBackup(async (restoreIt) => {
    (repairMissingFolderRefs as jest.Mock).mockImplementationOnce(() => { throw new Error('the disk is full'); });
    const { warnings } = await restoreIt('replace');
    expect(folderWarnings(warnings)).toHaveLength(1);
    expect(linkAt(lost, 'Archive/harbor.md').folderId).toBe(GONE);
  });
  repairMissingFolderRefs(db(), { stampUpdatedAt: false });
}, 240_000);

it('a character brought back from the archive has a subfolder filed under its parent', async () => {
  const character = await repos().characters.create({ name: 'Isolde Pemberton' } as never);
  const vault = (await repos().characters.findByIdRaw(character.id))!.characterDocumentMountPointId!;
  await put(vault, 'Archive/old/tower.md');
  await put(vault, 'Letters/1921/quay.md');
  db().prepare(`UPDATE doc_mount_folders SET parentId = ? WHERE mountPointId = ? AND path = 'Archive/old'`).run(GONE, vault);
  db().prepare(`DELETE FROM doc_mount_folders WHERE mountPointId = ? AND path = 'Archive'`).run(vault);
  const at = (path: string) => foldersOf(vault).find((one) => one.path === path);
  const before = { old: at('Archive/old')!, letters: at('Letters')!, year: at('Letters/1921')! };

  await expect(archiveCharacter(SINGLE_USER_ID, character.id)).resolves.toMatchObject({ archived: true, pruneComplete: true });
  expect(at('Archive/old')).toBeUndefined();
  await rehydrateCharacter(SINGLE_USER_ID, character.id);

  expect(at('Archive')).toMatchObject({ parentId: null });
  expect(at('Archive/old')).toMatchObject({ id: before.old.id, parentId: at('Archive')!.id });
  expect(linkAt(vault, 'Archive/old/tower.md').folderId).toBe(before.old.id);
  // A parent the archive holds is still found by its id.
  expect(at('Letters')).toMatchObject({ id: before.letters.id });
  expect(at('Letters/1921')).toMatchObject({ id: before.year.id, parentId: before.letters.id });
  expectNothingMissing();
}, 240_000);

it('a .qtap import into a store that has the parent files the subfolder under it', async () => {
  const id = await createStore('Pier');
  await put(id, 'Archive/old/tower.md');
  const file: any = await assembleExportFromStream((async function* () {
    const selection = { type: 'document-stores', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as any);
  await repos().docMountFileLinks.deleteWithGC(linkAt(id, 'Archive/old/tower.md').id);
  await repos().docMountFolders.deleteByMountPointId(id);
  const archiveId = await ensureFolderPath(id, 'Archive');

  await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'skip', includeMemories: false, includeRelatedEntities: false } as any);

  const [archive, old, ...more] = foldersOf(id);
  expect(more).toEqual([]);
  expect(archive).toMatchObject({ id: archiveId, path: 'Archive', parentId: null });
  expect(old).toMatchObject({ path: 'Archive/old', parentId: archiveId });
}, 240_000);
