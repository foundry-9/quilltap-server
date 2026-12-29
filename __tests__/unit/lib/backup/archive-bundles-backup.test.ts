/**
 * Backups and archive bundles once the `files` table is gone (refactor 4.17
 * file identity §5.7 and §5.9, Phase 11).
 *
 * A backup made from 4.19 writes no `data/files.json`: a stored file is its
 * document-store link, which the doc-mount tables carry, and an archived
 * character's bundle travels at `files/<archiveFileId>/character-archive.qtap`
 * beside its `bundle.json` sidecar. Restore reads both shapes: a 4.19
 * backup's bundles by their sidecars, and an older backup's `ARCHIVE` rows of
 * `files.json` as sidecars (its `BACKUP` rows ignored, its other rows kept for
 * the fold).
 *
 * The tests drive the real `createBackup` (shell `zip`) and the real
 * `parseBackupZip` (shell `unzip`), so the round trip is the one a user gets.
 *
 * Guards: lib/backup/backup-service.ts, lib/backup/restore/archive.ts
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));

const paths = { files: '' };
jest.mock('@/lib/paths', () => ({
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-archive-bundles-test-absent-plugins'),
  getThemesDir: jest.fn(() => '/tmp/qt-archive-bundles-test-absent-themes'),
  getFilesDir: jest.fn(() => paths.files),
}));

jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn(() => null) }));
jest.mock('@/lib/database/backends/sqlite/protection', () => ({ runBackupCheckpoint: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn(() => null) }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({ runLLMLogsBackupCheckpoint: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => null),
  isMountIndexDegraded: jest.fn(() => true),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({ runMountIndexBackupCheckpoint: jest.fn() }));

import { createBackup } from '@/lib/backup/backup-service';
import { parseBackupZip, getArchiveBundleFromExtractedBackup, cleanupDir } from '@/lib/backup/restore/archive';
import { previewRestore } from '@/lib/backup/restore/preview';
import { writeArchiveBundleBytes, writeArchiveSidecar, type ArchiveBundleSidecar } from '@/lib/characters/archive-bundles';
import { getRepositories } from '@/lib/repositories/factory';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';

const BUNDLE = '0f0f0f0f-1111-4222-8333-444444444444';
const OLD_BUNDLE = '0e0e0e0e-1111-4222-8333-555555555555';
const STAMP = '2026-12-01T09:00:00.000Z';
const BUNDLE_BYTES = Buffer.from('encrypted bundle bytes');

const SIDECAR: ArchiveBundleSidecar = {
  id: BUNDLE,
  sha256: 'c'.repeat(64),
  size: BUNDLE_BYTES.length,
  originalFilename: 'Bertie Wooster.qtap',
  mimeType: 'application/octet-stream',
  createdAt: STAMP,
  updatedAt: STAMP,
};

/** Any repository, any method: resolves to []. */
function stub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>();
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop];
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue(prop.startsWith('readEvery') ? { rows: [], skipped: [] } : []));
      return cache.get(prop);
    },
  });
}
function repos() {
  const cache = new Map<string, unknown>();
  return new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (!cache.has(prop)) cache.set(prop, prop === 'llmLogs' ? stub({ readEveryInBatches: async function* () {} }) : stub());
      return cache.get(prop);
    },
  });
}

let work: string;

beforeEach(() => {
  jest.clearAllMocks();
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-archive-bundles-'));
  paths.files = path.join(work, 'files');
  fs.mkdirSync(paths.files, { recursive: true });
  (getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(repos(), repos()));
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

/** The archive's entry names. */
function zipEntries(zipPath: string): string[] {
  return execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

describe('a backup made from 4.19', () => {
  it('writes no files.json, and carries each archive bundle with its sidecar under files/<id>/', async () => {
    await writeArchiveBundleBytes(BUNDLE, BUNDLE_BYTES);
    await writeArchiveSidecar(SIDECAR);

    const { zipPath, manifest } = await createBackup('user-archive-bundles');
    try {
      const entries = zipEntries(zipPath);
      expect(entries.some((e) => e.endsWith('/data/files.json'))).toBe(false);
      expect(entries.some((e) => e.endsWith('/data/folders.json'))).toBe(false);
      expect(entries.some((e) => e.endsWith(`/files/${BUNDLE}/character-archive.qtap`))).toBe(true);
      expect(entries.some((e) => e.endsWith(`/files/${BUNDLE}/bundle.json`))).toBe(true);
      expect(manifest.counts).not.toHaveProperty('files');
      expect(manifest.counts.archiveBundles).toBe(1);

      // Round trip: the parser reads the bundle back by its sidecar.
      const { data, extractDir, rootFolder } = await parseBackupZip(zipPath);
      try {
        expect(data.files).toBeUndefined();
        expect(data.archiveBundles).toEqual([{ sidecar: SIDECAR, bytesKeys: [`${BUNDLE}/character-archive.qtap`] }]);
        const bytes = await getArchiveBundleFromExtractedBackup(path.join(extractDir, rootFolder), data.archiveBundles![0]);
        expect(bytes).toEqual(BUNDLE_BYTES);
      } finally {
        await cleanupDir(extractDir);
      }

      const preview = await previewRestore(zipPath);
      expect(preview).toMatchObject({ files: 0, archiveBundles: 1 });
    } finally {
      fs.rmSync(path.dirname(zipPath), { recursive: true, force: true });
    }
  });

  it('leaves out a bundle whose bytes are gone', async () => {
    await writeArchiveSidecar(SIDECAR);

    const { zipPath } = await createBackup('user-archive-bundles');
    try {
      expect(zipEntries(zipPath).some((e) => e.includes(`/files/${BUNDLE}/`))).toBe(false);
    } finally {
      fs.rmSync(path.dirname(zipPath), { recursive: true, force: true });
    }
  });
});

describe('a backup made before 4.19', () => {
  /** Stage and zip a format-5 backup whose files.json holds the given rows. */
  function oldBackup(rows: unknown[], extraFiles: Record<string, Buffer> = {}): string {
    const root = path.join(work, 'stage', 'quilltap-backup-2026-11-01');
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({
      version: '1.0', backupFormat: 5, createdAt: STAMP, userId: 'u', appVersion: '4.18.0', counts: { files: rows.length },
    }));
    for (const name of ['characters', 'chats', 'tags', 'connection-profiles', 'image-profiles', 'embedding-profiles', 'memories']) {
      fs.writeFileSync(path.join(root, 'data', `${name}.json`), '[]');
    }
    fs.writeFileSync(path.join(root, 'data', 'files.json'), JSON.stringify(rows));
    for (const [key, bytes] of Object.entries(extraFiles)) {
      fs.mkdirSync(path.dirname(path.join(root, 'files', key)), { recursive: true });
      fs.writeFileSync(path.join(root, 'files', key), bytes);
    }
    const zipPath = path.join(work, 'old.zip');
    execFileSync('zip', ['-qr', zipPath, 'quilltap-backup-2026-11-01'], { cwd: path.join(work, 'stage') });
    return zipPath;
  }

  const row = (id: string, category: string, extra: Record<string, unknown> = {}) => ({
    id, sha256: 'd'.repeat(64), originalFilename: `${category.toLowerCase()}.bin`, mimeType: 'application/octet-stream',
    size: BUNDLE_BYTES.length, linkedTo: [], tags: [], source: 'SYSTEM', category, createdAt: STAMP, updatedAt: STAMP, ...extra,
  });

  it('reads an ARCHIVE row as a bundle with its sidecar, ignores BACKUP rows, and keeps the rest for the fold', async () => {
    const zipPath = oldBackup(
      [
        row(OLD_BUNDLE, 'ARCHIVE', { originalFilename: 'Madeline.qtap', storageKey: `${OLD_BUNDLE}/character-archive.qtap` }),
        row('0d0d0d0d-1111-4222-8333-666666666666', 'BACKUP', { folderPath: '/backups' }),
        row('0c0c0c0c-1111-4222-8333-777777777777', 'IMAGE', { source: 'UPLOADED', storageKey: 'mount-blob:mp:blob' }),
      ],
      { [`${OLD_BUNDLE}/character-archive.qtap`]: BUNDLE_BYTES },
    );

    const { data, extractDir, rootFolder } = await parseBackupZip(zipPath);
    try {
      expect(data.files?.map((f) => f.category)).toEqual(['IMAGE']);
      expect(data.archiveBundles).toHaveLength(1);
      const [bundle] = data.archiveBundles!;
      expect(bundle.sidecar).toEqual({
        id: OLD_BUNDLE, sha256: 'd'.repeat(64), size: BUNDLE_BYTES.length, originalFilename: 'Madeline.qtap',
        mimeType: 'application/octet-stream', createdAt: STAMP, updatedAt: STAMP,
      });
      expect(await getArchiveBundleFromExtractedBackup(path.join(extractDir, rootFolder), bundle)).toEqual(BUNDLE_BYTES);
    } finally {
      await cleanupDir(extractDir);
    }

    // The preview counts the stored-file row and the bundle apart.
    expect(await previewRestore(zipPath)).toMatchObject({ files: 1, archiveBundles: 1 });
  });

  it('answers null for a bundle whose bytes the backup lacks', async () => {
    const zipPath = oldBackup([row(OLD_BUNDLE, 'ARCHIVE', { storageKey: `${OLD_BUNDLE}/character-archive.qtap` })]);

    const { data, extractDir, rootFolder } = await parseBackupZip(zipPath);
    try {
      expect(await getArchiveBundleFromExtractedBackup(path.join(extractDir, rootFolder), data.archiveBundles![0])).toBeNull();
    } finally {
      await cleanupDir(extractDir);
    }
  });
});
