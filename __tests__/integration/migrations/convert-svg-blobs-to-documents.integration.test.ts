/**
 * `convert-svg-blobs-to-documents-v1` (#768) on a real instance, started as an
 * upgrade: the ledger says the instance was born on 4.20 and has not run the
 * migration, and the `.svg` files are blobs, as 4.20 kept every one.
 *
 * A picture kept in an album holds its record (who kept it, its tags, the
 * scene) in its link's `extractedText` and nowhere else. The migration must
 * leave such a link, its record and its search chunks exactly as they were,
 * on the first start and on any later one: with nothing to convert it is not
 * recorded, and is asked again at every start.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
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

jest.mock('@/lib/services/markdown-renderer.service', () => ({
  renderMarkdownToHtml: jest.fn(async () => ''),
  canPreRenderMessage: () => false,
}));

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getSQLiteDatabasePath } from '@/lib/paths';
import { openEncryptedSqlite } from '@/migrations/lib/database-utils';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { loadMigrationState } from '@/migrations/state';
import { convertSvgBlobsToDocumentsMigration as migration } from '@/migrations/scripts/convert-svg-blobs-to-documents-v1';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { linkFile } from '@/lib/mount-index/file-ops';
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album';
import { parseKeptImageFrontmatter } from '@/lib/photos/keep-image-markdown';

const svg = (n: number) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><circle r="${n}"/></svg>`);

let instance: RealInstance;
let storeId: string;

/** An `.svg` as 4.20 stored it: a blob. */
async function putBlob(relativePath: string, data: Buffer, description?: string): Promise<string> {
  const stored = await storeMountFile({
    mountPointId: storeId,
    relativePath,
    data,
    originalMimeType: 'image/svg+xml',
    originalFileName: 'My Map.svg',
    description,
    treatNativeTextAsDocument: false,
    enqueueEmbedding: false,
  });
  return stored.linkId!;
}

async function keepInAlbum(source: string, caption: string): Promise<string> {
  const saved = await saveImageToAlbum({
    mountPointId: storeId,
    fileId: source,
    caption,
    tags: ['heraldry', 'gift'],
    attribution: { name: 'Hester Vane', id: 'abc', role: 'character' },
  });
  return saved.linkId;
}

/** The link's row and its chunks, as the database holds them. */
function rowsOf(linkId: string) {
  const db = getRawMountIndexDatabase()!;
  return {
    link: db.prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(linkId) as Record<string, unknown>,
    chunks: db.prepare('SELECT * FROM doc_mount_chunks WHERE linkId = ? ORDER BY chunkIndex').all(linkId) as unknown[],
  };
}

async function start(): Promise<{ ran: boolean; recorded: boolean }> {
  const { migrationRunner } = await import('@/migrations');
  const run = await migrationRunner.runMigrations();
  const state = await loadMigrationState();
  await migrationRunner.cleanup();
  const own = run.results.find((r) => r.id === migration.id);
  if (own && !own.success) throw new Error(own.error ?? own.message);
  return { ran: !!own, recorded: state.completedMigrations.some((m) => m.id === migration.id) };
}

beforeAll(async () => {
  instance = await startRealInstance('convert-svg-blobs');
  const repos = getRepositories();
  storeId = (await repos.docMountPoints.create({
    name: 'Drawings', basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
    conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;

  const db = openEncryptedSqlite(getSQLiteDatabasePath());
  db.prepare('DELETE FROM migrations_state WHERE id = ?').run(migration.id);
  db.prepare("UPDATE migrations_state SET quilltapVersion = '4.20.0'").run();
  db.close();
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

it('leaves a picture kept in an album alone at every start, and converts the rest once', async () => {
  // First 5.0 start: nothing to convert, so nothing is recorded.
  await expect(start()).resolves.toEqual({ ran: false, recorded: false });

  // An album save afterwards, whose source has since been deleted: still
  // nothing for the migration to do at the next start.
  const source = await putBlob('uploads/crest.svg', svg(9));
  const album = await keepInAlbum(source, 'The family crest');
  await getRepositories().docMountFileLinks.deleteWithGC(source);
  const kept = rowsOf(album);
  expect(parseKeptImageFrontmatter(kept.link.extractedText as string).tags).toEqual(['heraldry', 'gift']);
  expect(kept.chunks.length).toBeGreaterThan(0);
  await expect(start()).resolves.toEqual({ ran: false, recorded: false });
  expect(rowsOf(album)).toEqual(kept);

  // A plain drawing, and one that shares its bytes with a kept picture.
  const plain = await putBlob('art/map.svg', svg(4), 'A map of the harbour');
  const shared = await putBlob('art/crest.svg', svg(9));
  await expect(start()).resolves.toEqual({ ran: true, recorded: true });

  expect(rowsOf(album)).toEqual(kept);
  const repos = getRepositories();
  const converted = await repos.docMountFileLinks.findByIdWithContent(plain);
  expect(converted).toMatchObject({
    fileType: 'txt',
    description: 'A map of the harbour',
    originalFileName: 'My Map.svg',
    originalMimeType: 'image/svg+xml',
  });
  expect((await repos.docMountDocuments.findByMountPointAndPath(storeId, 'art/map.svg'))!.content).toBe(svg(4).toString());
  expect((await repos.docMountFileLinks.findByIdWithContent(shared))!.fileType).toBe('txt');
  const keptLink = (await repos.docMountFileLinks.findByIdWithContent(album))!;
  expect(keptLink.fileType).toBe('blob');
  expect(await repos.docMountBlobs.readDataByFileId(keptLink.fileId)).toEqual(svg(9));

  // Run again, by hand: it answers no, and changes nothing if it is run anyway.
  await expect(migration.shouldRun()).resolves.toBe(false);
  const before = [album, plain, shared].map(rowsOf);
  await expect(migration.run()).resolves.toMatchObject({ success: true, itemsAffected: 0 });
  expect([album, plain, shared].map(rowsOf)).toEqual(before);
}, 120_000);

it('counts every hard link of a drawing as converted, and keeps each drawing\'s own modified time', async () => {
  const repos = getRepositories();
  const first = await putBlob('maps/coast.svg', svg(21));
  await linkFile({
    sourceMountPointId: storeId,
    sourcePath: 'maps/coast.svg',
    destMountPointId: storeId,
    destPath: 'maps/shore.svg',
  });
  const second = (await repos.docMountFileLinks.findByMountPointAndPath(storeId, 'maps/shore.svg'))!.id;
  expect(rowsOf(second).link.linkGroupId).toBeTruthy();
  expect(rowsOf(second).link.linkGroupId).toBe(rowsOf(first).link.linkGroupId);

  const alone = await putBlob('maps/river.svg', svg(22));
  const times: Record<string, string> = {
    [first]: '2025-01-02T03:04:05.000Z',
    [second]: '2025-02-03T04:05:06.000Z',
    [alone]: '2025-03-04T05:06:07.000Z',
  };
  for (const [id, time] of Object.entries(times)) {
    getRawMountIndexDatabase()!.prepare('UPDATE doc_mount_file_links SET lastModified = ? WHERE id = ?').run(time, id);
  }

  const outcome = await migration.run();

  expect(Object.fromEntries(Object.keys(times).map((id) => [id, rowsOf(id).link.lastModified]))).toEqual(times);
  expect(outcome).toMatchObject({ success: true, itemsAffected: 3 });
  expect(outcome.message).toContain('Converted 3 SVG blob(s) to documents, left 0 as blobs');
  for (const id of [first, second, alone]) {
    expect((await repos.docMountFileLinks.findByIdWithContent(id))!.fileType).toBe('txt');
  }
}, 120_000);
