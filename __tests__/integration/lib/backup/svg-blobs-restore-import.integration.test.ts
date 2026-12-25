/**
 * `.svg` files that arrive in a backup, a `.qtap` file or a character archive
 * made before 5.0 become documents when plain, and stay pictures when kept in
 * an album (#1002). The upgrade's migration has run here already, as on every
 * new 5.0 instance, so nothing but the restore and the import can do it. A
 * real instance, whose stores are made to hold blobs, as 4.20 kept them.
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

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { linkFile } from '@/lib/mount-index/file-ops';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album';

const svg = (n: number) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><circle r="${n}"/></svg>`);
const CHANGED = '2025-01-02T03:04:05.000Z';

let instance: RealInstance;
const repos = () => getRepositories();
const row = (linkId: string) =>
  getRawMountIndexDatabase()!.prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(linkId) as Record<string, any>;
const setChanged = (mountPointId: string) =>
  getRawMountIndexDatabase()!.prepare('UPDATE doc_mount_file_links SET lastModified = ? WHERE mountPointId = ?').run(CHANGED, mountPointId);

/** An `.svg` as 4.20 stored it: a blob. */
async function putBlob(mountPointId: string, relativePath: string, data: Buffer): Promise<string> {
  const stored = await storeMountFile({
    mountPointId, relativePath, data, originalMimeType: 'image/svg+xml', treatNativeTextAsDocument: false, enqueueEmbedding: false,
  });
  expect(stored.kind).toBe('blob');
  return stored.linkId!;
}

/** Each `.svg` of a store by path: how it is kept, and its link. */
async function drawings(mountPointId: string) {
  const links = await repos().docMountFileLinks.findByMountPointId(mountPointId);
  return Object.fromEntries(
    links.filter((link) => link.relativePath.endsWith('.svg')).map((link) => [link.relativePath, { kind: link.fileType === 'blob' ? 'picture' : 'document', id: link.id }]),
  );
}
const kinds = async (mountPointId: string) =>
  Object.fromEntries(Object.entries(await drawings(mountPointId)).map(([path, { kind }]) => [path, kind]));

/** A store as an older version left it: a plain drawing, a hard-linked pair, one that is not text, one kept in an album. */
async function oldStore(name: string): Promise<string> {
  const { id } = await repos().docMountPoints.create({
    name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  await putBlob(id, 'art/map.svg', svg(4));
  await putBlob(id, 'art/noise.svg', Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff, 0xfe]), Buffer.from('</svg>')]));
  await putBlob(id, 'maps/coast.svg', svg(21));
  await linkFile({ sourceMountPointId: id, sourcePath: 'maps/coast.svg', destMountPointId: id, destPath: 'maps/shore.svg' });
  const source = await putBlob(id, 'uploads/crest.svg', svg(9));
  await saveImageToAlbum({
    mountPointId: id, fileId: source, caption: 'The family crest', tags: ['heraldry'],
    attribution: { name: 'Hester Vane', id: 'abc', role: 'character' },
  });
  await repos().docMountFileLinks.deleteWithGC(source);
  setChanged(id);
  return id;
}

/** What {@link oldStore} becomes: everything but the album's and the one that is not text. */
async function expectConverted(mountPointId: string) {
  const found = await drawings(mountPointId);
  const album = Object.keys(found).find((path) => !/^(art|maps)\//.test(path))!;
  expect(await kinds(mountPointId)).toEqual({
    'art/map.svg': 'document', 'maps/coast.svg': 'document', 'maps/shore.svg': 'document',
    'art/noise.svg': 'picture', [album]: 'picture',
  });
  expect(row(found[album].id).extractedText).toContain('The family crest');
  expect((await repos().docMountDocuments.findByMountPointAndPath(mountPointId, 'art/map.svg'))!.content).toBe(svg(4).toString());
  return found;
}

const storesNamed = async (name: string) => (await repos().docMountPoints.findAll()).filter((one) => one.name.startsWith(name));

beforeAll(async () => { instance = await startRealInstance('svg-restore-import'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('a restore converts them, ids and dates unchanged, and leaves what was here alone', async () => {
  const id = await oldStore('Drawings');
  const before = await drawings(id);
  expect(new Set(Object.values(before).map((one) => one.kind))).toEqual(new Set(['picture']));
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  try {
    // Beside the original, which this restore did not write.
    const added = await restore(zipPath, { mode: 'new-account' });
    expect(added.warnings.filter((warning) => /SVG/.test(warning))).toEqual([]);
    const copy = (await storesNamed('Drawings')).find((one) => one.id !== id)!;
    const copied = await expectConverted(copy.id);
    for (const { id: linkId } of Object.values(copied)) expect(row(linkId).lastModified).toBe(CHANGED);
    expect(row(copied['maps/coast.svg'].id).linkGroupId).toBe(row(copied['maps/shore.svg'].id).linkGroupId);
    expect(await drawings(id)).toEqual(before);

    // In its place.
    await restore(zipPath, { mode: 'replace' });
    const replaced = await expectConverted(id);
    for (const [path, { id: linkId }] of Object.entries(before)) {
      expect(replaced[path].id).toBe(linkId);
      expect(row(linkId).lastModified).toBe(CHANGED);
    }
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}, 240_000);

it('a .qtap import converts them, under the ids the import gives them', async () => {
  const id = await oldStore('Sketches');
  const file: any = await assembleExportFromStream((async function* () {
    const selection = { type: 'document-stores', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as any);
  expect(file.data.blobs).toHaveLength(5);

  const result = await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as any);

  expect(result.warnings.filter((warning) => /SVG/.test(warning))).toEqual([]);
  const copy = (await storesNamed('Sketches')).find((one) => one.id !== id)!;
  await expectConverted(copy.id);
  expect(new Set(Object.values(await kinds(id)))).toEqual(new Set(['picture']));
}, 240_000);

it('a character brought back from an older archive has them converted, and can be archived again', async () => {
  const character = await repos().characters.create({ name: 'Isolde Pemberton' } as never);
  const vault = (await repos().characters.findByIdRaw(character.id))!.characterDocumentMountPointId!;
  const linkId = await putBlob(vault, 'Sketches/tower.svg', svg(33));
  setChanged(vault);

  await expect(archiveCharacter(SINGLE_USER_ID, character.id)).resolves.toMatchObject({ archived: true, pruneComplete: true });
  expect(await kinds(vault)).toEqual({});
  await rehydrateCharacter(SINGLE_USER_ID, character.id);
  expect(await drawings(vault)).toEqual({ 'Sketches/tower.svg': { kind: 'document', id: linkId } });

  await expect(archiveCharacter(SINGLE_USER_ID, character.id)).resolves.toMatchObject({ archived: true, pruneComplete: true });
  await rehydrateCharacter(SINGLE_USER_ID, character.id);
  expect(await drawings(vault)).toEqual({ 'Sketches/tower.svg': { kind: 'document', id: linkId } });
  expect((await repos().docMountDocuments.findByMountPointAndPath(vault, 'Sketches/tower.svg'))!.content).toBe(svg(33).toString());
}, 240_000);
