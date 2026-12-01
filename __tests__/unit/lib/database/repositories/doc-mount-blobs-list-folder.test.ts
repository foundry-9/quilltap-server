/**
 * @jest-environment node
 *
 * `DocMountBlobsRepository.listByMountPoint` with a folder: the folder is a
 * literal path prefix. `_` and `%` in a folder name are characters of the
 * name, not LIKE wildcards, so `my_photos` lists what is under `my_photos/`
 * and nothing under `myXphotos/`.
 *
 * Real SQLite, on the tables the repositories mint from their Zod schemas.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));

// ── Load the real native SQLite driver (not the jest mock alias) ──────────────
function loadDriver() {
  const repoRoot = process.cwd();
  const candidates = [
    () => require(path.join(repoRoot, 'node_modules', 'better-sqlite3')),
    () => require(path.join(repoRoot, 'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers')),
    () => require('better-sqlite3-multiple-ciphers'),
  ];
  for (const candidate of candidates) {
    try {
      const Driver = candidate();
      const probe = new Driver(':memory:');
      const isReal = probe.prepare('SELECT 1').readonly === true;
      probe.close();
      if (isReal) return Driver;
    } catch {
      // try the next candidate
    }
  }
  throw new Error('doc-mount-blobs-list-folder.test: no real SQLite binding available');
}
const Database = loadDriver();

const MP = randomUUID();
const OTHER_MP = randomUUID();

let db: any;
let links: DocMountFileLinksRepository;
let blobs: DocMountBlobsRepository;

async function writeBlob(mountPointId: string, relativePath: string) {
  const data = Buffer.from(`bytes of ${mountPointId}/${relativePath}`);
  await links.linkBlobContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    originalFileName: path.posix.basename(relativePath),
    originalMimeType: 'application/octet-stream',
    storedMimeType: 'application/octet-stream',
    sha256: createHash('sha256').update(data).digest('hex'),
    data,
    normalizeImages: false,
  });
}

const pathsIn = async (folder: string, mountPointId = MP): Promise<string[]> =>
  (await blobs.listByMountPoint(mountPointId, { folder })).map(b => b.relativePath);

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  blobs = new DocMountBlobsRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await blobs.findByFileId('seed');
  await links.findByMountPointId('seed');

  for (const relativePath of [
    'my_photos/a.bin',
    'my_photos/album/b.bin',
    'myXphotos/c.bin',
    'my-photos/d.bin',
    '100%/e.bin',
    '100abc/f.bin',
    'loose.bin',
  ]) {
    await writeBlob(MP, relativePath);
  }
  await writeBlob(OTHER_MP, 'my_photos/elsewhere.bin');
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('listByMountPoint with a folder', () => {
  it('treats an underscore in the folder name as an underscore', async () => {
    expect(await pathsIn('my_photos')).toEqual(['my_photos/a.bin', 'my_photos/album/b.bin']);
  });

  it('treats a percent sign in the folder name as a percent sign', async () => {
    expect(await pathsIn('100%')).toEqual(['100%/e.bin']);
  });

  it('takes the folder with or without a trailing slash, and stays inside the store', async () => {
    expect(await pathsIn('my_photos/')).toEqual(['my_photos/a.bin', 'my_photos/album/b.bin']);
    expect(await pathsIn('my_photos', OTHER_MP)).toEqual(['my_photos/elsewhere.bin']);
  });

  it('still matches the folder without regard to ASCII case, as paths do', async () => {
    expect(await pathsIn('MY_PHOTOS')).toEqual(['my_photos/a.bin', 'my_photos/album/b.bin']);
  });

  it('lists the whole store when no folder is given', async () => {
    expect((await blobs.listByMountPoint(MP)).map(b => b.relativePath)).toHaveLength(7);
  });
});
