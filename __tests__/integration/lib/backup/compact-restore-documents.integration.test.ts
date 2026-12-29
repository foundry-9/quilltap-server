/**
 * A compact backup carries no document chunks, so a restore of one makes them
 * again (refactor 5.1, S14.P28, L319). Before, each file came back saying that
 * it had chunks, and every scan believed it. A real instance and a real folder.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// A file that is restored is queued for its vectors: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { chunkAndInsertExtractedText } from '@/lib/photos/chunk-extracted-text';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { reindexLinks } from '@/lib/mount-index/reindex';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { logger } from '@/lib/logger';
import { startupProgress } from '@/lib/startup/progress';
import { startupState } from '@/lib/startup/startup-state';
import type { StartupContext } from '@/lib/startup/phases/types';
import { SERVER_STARTUP_PHASES } from '@/lib/startup/phases/server';
import { sha256OfString } from '@/lib/utils/sha256';

let instance: RealInstance | undefined;
let folder: string;
const repos = () => getRepositories();

const FILES = ['album/pier.webp', 'on-disk.md', 'papers/ferry.txt', 'papers/quay.txt', 'tide.md'];
const DIAGRAM = 'plan.mmd';

interface FileRow { id: string; mountPointId: string; path: string; claimed: number; chunks: number; updatedAt: string }
const files = () =>
  getRawMountIndexDatabase()!
    .prepare(
      `SELECT l.id, l.mountPointId, l.relativePath AS path, l.chunkCount AS claimed, l.updatedAt,
              (SELECT COUNT(*) FROM doc_mount_chunks c WHERE c.linkId = l.id) AS chunks
         FROM doc_mount_file_links l WHERE l.relativePath IN (${FILES.map(() => '?').join(', ')}) ORDER BY l.relativePath, l.id`,
    )
    .all(...FILES) as FileRow[];
const chunkIds = () =>
  (getRawMountIndexDatabase()!.prepare('SELECT id FROM doc_mount_chunks ORDER BY id').all() as Array<{ id: string }>).map((row) => row.id);

const makeStore = async (name: string, basePath: string) => (await repos().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

/** Wait for what goes on behind the answer; the caller says what is wrong when it never comes. */
async function settle(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
}

beforeAll(async () => {
  instance = await startRealInstance('compact-restore-documents');
  folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'compact-restore-documents-')));
  fs.writeFileSync(path.join(folder, 'on-disk.md'), 'The buoy bell rings twice.');
  fs.writeFileSync(path.join(folder, DIAGRAM), 'graph TD; Quay-->Pier');
  const cellar = await makeStore('Cellar', '');
  const shelf = await makeStore('Harbor Shelf', folder);

  await storeMountFile({ mountPointId: cellar, relativePath: 'tide.md', data: Buffer.from('The tide is out.'), originalMimeType: 'text/markdown' });
  await storeMountFile({
    mountPointId: cellar, relativePath: 'papers/quay.txt', data: Buffer.from('The quay is swept at dawn.'),
    originalMimeType: 'text/plain', treatNativeTextAsDocument: false, assetStorage: 'database',
  });
  await storeMountFile({
    mountPointId: shelf, relativePath: 'papers/ferry.txt', data: Buffer.from('The ferryman counts the lamps.'),
    originalMimeType: 'text/plain', treatNativeTextAsDocument: false, assetStorage: 'database',
  });
  // A picture kept in an album: its record is what search finds.
  const record = '# The pier at dusk';
  const picture = await repos().docMountFileLinks.linkBlobContent({
    mountPointId: cellar, relativePath: 'album/pier.webp', fileName: 'pier.webp', folderId: null,
    originalFileName: 'pier.webp', originalMimeType: 'image/webp', storedMimeType: 'image/webp',
    sha256: sha256OfString('not much of a picture'), data: Buffer.from('not much of a picture'), normalizeImages: false,
    extractedText: record, extractedTextSha256: sha256OfString(record), extractionStatus: 'converted',
  } as never);
  await chunkAndInsertExtractedText({
    linkId: picture.link.id, mountPointId: cellar, relativePath: picture.link.relativePath, extractedText: record, repos: repos(),
  });
  await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
  await settle(() => files().every((file) => file.chunks > 0));
}, 240_000);
afterAll(async () => {
  await instance?.stop();
  fs.rmSync(folder, { recursive: true, force: true });
});

async function backUpThenRestore(mode: 'replace' | 'new-account', compact: boolean) {
  const { zipPath } = await createBackup(SINGLE_USER_ID, { compact });
  try {
    return await restore(zipPath, { mode });
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}

it('starts with chunks for every file', () => {
  expect(files().map(({ path: at, claimed, chunks }) => [at, claimed, chunks])).toEqual(FILES.map((at) => [at, 1, 1]));
});

it('a full backup comes back with its own chunks, and nothing is chunked again', async () => {
  const before = { files: files(), chunks: chunkIds() };
  await backUpThenRestore('replace', false);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect({ files: files(), chunks: chunkIds() }).toEqual(before);
}, 240_000);

it.each(['new-account', 'replace'] as const)('L319: every document of a compact backup has its chunks again (%s)', async (mode) => {
  const before = new Set(files().map((file) => file.id));
  const summary = await backUpThenRestore(mode, true);
  const restored = () => files().filter((file) => mode === 'replace' || !before.has(file.id));
  expect(restored().length).toBeGreaterThanOrEqual(FILES.length);

  await settle(() => restored().every((file) => file.chunks > 0));
  expect(restored().map(({ path: at, claimed, chunks }) => [at, claimed, chunks])).toEqual(restored().map((file) => [file.path, 1, 1]));
  expect(summary.warnings.join(' ')).not.toContain('next touched');
}, 240_000);

it('a scan makes the chunks a file on disk lacks, once, and leaves a diagram alone', async () => {
  const [onDisk] = files().filter((file) => file.path === 'on-disk.md');
  const db = getRawMountIndexDatabase()!;
  db.prepare('DELETE FROM doc_mount_chunks WHERE linkId = ?').run(onDisk.id);
  db.prepare('UPDATE doc_mount_file_links SET chunkCount = 0 WHERE id = ?').run(onDisk.id);

  const scan = async () => scanMountPoint((await repos().docMountPoints.findById(onDisk.mountPointId))!);
  expect(await scan()).toMatchObject({ filesModified: 1, chunksCreated: 1, errors: [] });
  expect(files().find((file) => file.id === onDisk.id)).toMatchObject({ claimed: 1, chunks: 1 });
  expect(await scan()).toMatchObject({ filesModified: 0, chunksCreated: 0, errors: [] });
});

it('L319: a store that was being scanned when it was backed up is scanned after the restore', async () => {
  getRawMountIndexDatabase()!.prepare("UPDATE doc_mount_points SET scanStatus = 'scanning'").run();
  await backUpThenRestore('replace', true);
  await settle(() => files().every((file) => file.chunks > 0));
  expect(files().filter((file) => file.chunks !== 1)).toEqual([]);
}, 240_000);

it('L319: a file whose backup holds only a part of its chunks is chunked again', async () => {
  const [partial] = files().filter((file) => file.path === 'tide.md');
  getRawMountIndexDatabase()!.prepare('UPDATE doc_mount_file_links SET chunkCount = 2 WHERE id = ?').run(partial.id);
  await backUpThenRestore('replace', false);
  const now = () => files().find((file) => file.id === partial.id);
  await settle(() => now()?.claimed === 1);
  expect(now()).toMatchObject({ claimed: 1, chunks: 1 });
}, 240_000);

it('L319: a start makes the chunks that files say they have and do not', async () => {
  const db = getRawMountIndexDatabase()!;
  // As a restore of a compact backup left them before, and one with a part of its chunks.
  const partial = files().find((file) => file.path === 'tide.md')!;
  db.prepare('DELETE FROM doc_mount_chunks WHERE linkId <> ?').run(partial.id);
  for (const file of files()) db.prepare('UPDATE doc_mount_file_links SET chunkCount = ? WHERE id = ?').run(file.id === partial.id ? 2 : 1, file.id);
  expect(files().every((file) => file.claimed > file.chunks)).toBe(true);

  const phase = SERVER_STARTUP_PHASES.find((p) => p.id === 'mount-point-scan')!;
  await phase.run({ logger, startupState, startupProgress } as unknown as StartupContext);
  const whole = () => files().every((file) => file.chunks === 1 && file.claimed === 1);
  await settle(whole);
  expect(files().filter((file) => file.chunks !== 1 || file.claimed !== 1)).toEqual([]);

  // The next start finds nothing to do.
  const before = chunkIds();
  expect(await repos().docMountFileLinks.settleChunkCounts()).toBe(0);
  expect(chunkIds()).toEqual(before);
}, 240_000);

it('L319: a reindex takes the text of a picture that has no chunks, and of any picture when forced', async () => {
  const picture = files().find((file) => file.path === 'album/pier.webp')!;
  const store = (await repos().docMountPoints.findById(picture.mountPointId))!;
  const db = getRawMountIndexDatabase()!;
  const ofPicture = () => db.prepare('SELECT id FROM doc_mount_chunks WHERE linkId = ?').all(picture.id);
  db.prepare('DELETE FROM doc_mount_chunks WHERE linkId = ?').run(picture.id);
  db.prepare('UPDATE doc_mount_file_links SET chunkCount = 0 WHERE id = ?').run(picture.id);

  expect(await reindexLinks(store, { path: picture.path })).toMatchObject({ processed: 1, succeeded: 1, failed: 0 });
  const made = ofPicture();
  expect(made).toHaveLength(1);
  expect(await reindexLinks(store, { path: picture.path })).toMatchObject({ processed: 0, skipped: 1 });
  expect(ofPicture()).toEqual(made);
  expect(await reindexLinks(store, { path: picture.path, force: true })).toMatchObject({ succeeded: 1 });
  expect(ofPicture()).toHaveLength(1);
  expect(ofPicture()).not.toEqual(made);
});
