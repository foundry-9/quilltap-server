/**
 * Backups carry the legacy `files/<projectId>/` directory of a project that
 * names no official document store (refactor 4.17 Phase 11, F5).
 *
 * The doc tools read and write that directory as such a project's files
 * (`resolveProjectPath`). Before 4.19 the filesystem watcher gave each file
 * there a `files` row, which carried it into backups; with the table retired
 * the backup reads the directory itself, staging each file at
 * `files/<projectId>/<relativePath>` and listing it in
 * `data/legacy-project-files.json`. A project that names a store keeps its
 * files in the store, and what is left in its directory is stray: not
 * carried. Restore writes each file into its project's store (every restored
 * project has one) at the same relative path.
 *
 * The backup half drives the real `createBackup` (shell `zip`) and
 * `parseBackupZip` (shell `unzip`); the restore half reads the extracted
 * archive from disk and stops at the library writer.
 *
 * Guards: lib/backup/legacy-project-files.ts, lib/backup/backup-service.ts,
 * lib/backup/restore/archive.ts, lib/backup/restore/uuid-remap.ts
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
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-legacy-project-files-test-absent-plugins'),
  getThemesDir: jest.fn(() => '/tmp/qt-legacy-project-files-test-absent-themes'),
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

jest.mock('@/lib/mount-index/reach', () => ({ resolveProjectStore: jest.fn() }));
jest.mock('@/lib/file-storage/library-file-writer', () => ({ writeLibraryFileBytes: jest.fn() }));

import { createBackup } from '@/lib/backup/backup-service';
import { parseBackupZip, cleanupDir } from '@/lib/backup/restore/archive';
import { previewRestore } from '@/lib/backup/restore/preview';
import { remapBackupData } from '@/lib/backup/restore/uuid-remap';
import { UuidRemapper } from '@/lib/backup/uuid-remapper';
import { restoreLegacyProjectFiles, parseLegacyProjectFileEntry } from '@/lib/backup/legacy-project-files';
import { resolveProjectStore } from '@/lib/mount-index/reach';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { getRepositories } from '@/lib/repositories/factory';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';

const STORELESS = '0a0a0a0a-1111-4222-8333-444444444444';
const WITH_STORE = '0b0b0b0b-1111-4222-8333-555555555555';
const UNREADABLE = '0c0c0c0c-1111-4222-8333-666666666666';

const mockedResolve = resolveProjectStore as jest.MockedFunction<typeof resolveProjectStore>;
const mockedWrite = writeLibraryFileBytes as jest.MockedFunction<typeof writeLibraryFileBytes>;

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
function repos(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>();
  return new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop in overrides) return overrides[prop];
      if (!cache.has(prop)) cache.set(prop, stub());
      return cache.get(prop);
    },
  });
}

let work: string;

function put(rel: string, text: string): void {
  const abs = path.join(paths.files, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

function zipEntries(zipPath: string): string[] {
  return execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

beforeEach(() => {
  jest.clearAllMocks();
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-legacy-project-files-'));
  paths.files = path.join(work, 'files');
  fs.mkdirSync(paths.files, { recursive: true });

  const projectRows = [STORELESS, WITH_STORE, UNREADABLE].map((id) => ({ id, name: `Project ${id.slice(0, 4)}` }));
  const projects = stub({
    readEveryRaw: jest.fn().mockResolvedValue({ rows: projectRows, skipped: [] }),
    readEvery: jest.fn().mockResolvedValue({ rows: projectRows, skipped: [] }),
  });
  const llmLogs = stub({ readEveryInBatches: async function* () {} });
  (getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(repos({ projects, llmLogs }), repos()));

  mockedResolve.mockImplementation(async (projectId) => {
    if (projectId === UNREADABLE) throw new Error('store index unreadable');
    const unset = projectId === STORELESS;
    return {
      store: null,
      status: unset ? 'unset' : 'ok',
      mountPointId: unset ? null : 'mp-project',
      storeName: unset ? null : 'Project store',
      projectName: 'Project',
    } as Awaited<ReturnType<typeof resolveProjectStore>>;
  });
  mockedWrite.mockImplementation(async (input) => ({
    storageKey: 'mount-blob:mp:blob', storedMimeType: input.contentType, sizeBytes: input.content.length, sha256: 'f'.repeat(64),
    linkId: `link-${input.filename}`,
  }));
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

describe('a backup made from 4.19', () => {
  it('carries the legacy directory of a project that names no store, and not that of one that does', async () => {
    put(`${STORELESS}/notes.md`, 'the tide tables');
    put(`${STORELESS}/drafts/chapter-1.md`, 'It was a dark and stormy night');
    // What the files/ scanner skips is not carried either.
    put(`${STORELESS}/.DS_Store`, 'hidden');
    put(`${STORELESS}/old.meta.json`, '{}');
    // A project with a store keeps its files there; its directory holds strays.
    put(`${WITH_STORE}/stray.md`, 'a stray');
    // "Could not tell" never loses a file.
    put(`${UNREADABLE}/kept.md`, 'kept');

    const { zipPath, manifest } = await createBackup('user-legacy-project-files');
    try {
      const entries = zipEntries(zipPath);
      const carried = entries.filter((e) => /\/files\/.+[^/]$/.test(e)).map((e) => e.slice(e.indexOf('/files/') + '/files/'.length)).sort();
      expect(carried).toEqual([
        `${STORELESS}/drafts/chapter-1.md`,
        `${STORELESS}/notes.md`,
        `${UNREADABLE}/kept.md`,
      ]);
      expect(entries.some((e) => e.endsWith('/data/legacy-project-files.json'))).toBe(true);
      expect(manifest.counts.legacyProjectFiles).toBe(3);

      // Round trip: the parser reads the listing back, each entry keyed by the backup's own path.
      const { data, extractDir, rootFolder } = await parseBackupZip(zipPath);
      try {
        expect(data.legacyProjectFiles).toEqual([
          { projectId: STORELESS, relativePath: 'drafts/chapter-1.md', size: 30, bytesKey: `${STORELESS}/drafts/chapter-1.md` },
          { projectId: STORELESS, relativePath: 'notes.md', size: 15, bytesKey: `${STORELESS}/notes.md` },
          { projectId: UNREADABLE, relativePath: 'kept.md', size: 4, bytesKey: `${UNREADABLE}/kept.md` },
        ]);
        // Nothing here mistakes a project's directory for an archive bundle.
        expect(data.archiveBundles).toEqual([]);

        // Restore writes each into its project's store at the same relative path.
        const warnings: string[] = [];
        const restored = await restoreLegacyProjectFiles(path.join(extractDir, rootFolder), data.legacyProjectFiles!, warnings);
        expect(restored).toEqual({ restored: 3, withoutBytes: 0, failed: 0 });
        expect(warnings).toEqual([]);
        expect(mockedWrite).toHaveBeenCalledWith(expect.objectContaining({
          filename: 'chapter-1.md', projectId: STORELESS, folderPath: '/drafts/', contentType: 'text/markdown',
          content: Buffer.from('It was a dark and stormy night'),
          meta: { category: 'DOCUMENT', source: 'UPLOADED', tags: [] },
        }));
        expect(mockedWrite).toHaveBeenCalledWith(expect.objectContaining({ filename: 'notes.md', projectId: STORELESS, folderPath: '/' }));
      } finally {
        await cleanupDir(extractDir);
      }

      expect(await previewRestore(zipPath)).toMatchObject({ files: 3 });
    } finally {
      fs.rmSync(path.dirname(zipPath), { recursive: true, force: true });
    }
  });

  it('writes an empty listing when no project keeps a legacy directory', async () => {
    const { zipPath, manifest } = await createBackup('user-legacy-project-files');
    try {
      expect(manifest.counts.legacyProjectFiles).toBe(0);
      expect(zipEntries(zipPath).some((e) => e.includes('/files/'))).toBe(false);
    } finally {
      fs.rmSync(path.dirname(zipPath), { recursive: true, force: true });
    }
  });
});

describe('restoring the listing', () => {
  it('new-account mode: each file follows its project\'s new id; its bytes stay at the backup\'s own path', () => {
    const remapper = new UuidRemapper();
    const data = {
      manifest: { backupFormat: 5 },
      characters: [], chats: [], tags: [], connectionProfiles: [], imageProfiles: [], embeddingProfiles: [], memories: [],
      promptTemplates: [], roleplayTemplates: [], providerModels: [], llmLogs: [],
      projects: [{ id: STORELESS, name: 'Severed' }],
      legacyProjectFiles: [
        { projectId: STORELESS, relativePath: 'notes.md', size: 1, bytesKey: `${STORELESS}/notes.md` },
        // A project the backup does not carry names nothing here.
        { projectId: WITH_STORE, relativePath: 'other.md', size: 1, bytesKey: `${WITH_STORE}/other.md` },
      ],
    };

    const remapped = remapBackupData(data as never, remapper);

    const newId = remapper.lookup(STORELESS);
    expect(newId).toBeDefined();
    expect(newId).not.toBe(STORELESS);
    expect(remapped.legacyProjectFiles).toEqual([
      { projectId: newId, relativePath: 'notes.md', size: 1, bytesKey: `${STORELESS}/notes.md` },
    ]);
  });

  it('refuses a listing entry that would leave its project\'s directory', () => {
    expect(parseLegacyProjectFileEntry({ projectId: STORELESS, relativePath: '../escape.md', size: 1 })).toBeNull();
    expect(parseLegacyProjectFileEntry({ projectId: STORELESS, relativePath: '/abs.md', size: 1 })).toBeNull();
    expect(parseLegacyProjectFileEntry({ projectId: '../x', relativePath: 'a.md', size: 1 })).toBeNull();
    expect(parseLegacyProjectFileEntry({ projectId: STORELESS, relativePath: 'a/b.md', size: 2 })).toEqual({
      projectId: STORELESS, relativePath: 'a/b.md', size: 2, bytesKey: `${STORELESS}/a/b.md`,
    });
  });

  it('counts a listed file the backup lacks in one warning, and a refused write in its own', async () => {
    const root = path.join(work, 'extract');
    fs.mkdirSync(path.join(root, 'files', STORELESS), { recursive: true });
    fs.writeFileSync(path.join(root, 'files', STORELESS, 'here.md'), 'here');
    mockedWrite.mockRejectedValueOnce(new Error('The project could not be found'));
    const warnings: string[] = [];

    const result = await restoreLegacyProjectFiles(root, [
      { projectId: STORELESS, relativePath: 'here.md', size: 4, bytesKey: `${STORELESS}/here.md` },
      { projectId: STORELESS, relativePath: 'gone.md', size: 4, bytesKey: `${STORELESS}/gone.md` },
    ], warnings);

    expect(result).toEqual({ restored: 0, withoutBytes: 1, failed: 1 });
    expect(warnings).toEqual([
      'Failed to restore the project file "here.md": The project could not be found',
      '1 project file(s) the backup listed were not in it and were left out',
    ]);
  });
});
