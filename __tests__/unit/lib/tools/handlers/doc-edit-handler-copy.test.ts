/**
 * Unit tests for doc_copy_file handler behavior.
 *
 * Covers:
 * - Registration (name is in DOC_EDIT_TOOL_NAMES)
 * - Happy path: cross-store copy between two filesystem mounts
 * - Destination-is-directory: source basename is appended
 * - Empty dest_path → copy to dest root under source basename
 * - Same-store rejection (identical mountPointIds)
 * - Destination already exists → refused
 * - Destination taken between the check and the write → refused, not announced (#1101)
 * - Source file not found → refused
 * - Non-text source → refused
 * - Input validator
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

// ---------------------------------------------------------------------------
// Module mocks — must be declared before importing the module under test.
// ---------------------------------------------------------------------------

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('@/lib/doc-edit', () => {
  class PathResolutionError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'PathResolutionError';
      this.code = code;
    }
  }
  return {
    resolveDocEditPath: jest.fn(),
    readFileWithMtime: jest.fn(),
    writeFileWithMtimeCheck: jest.fn(),
    getAccessibleMountPoints: jest.fn(),
    isTextFile: jest.fn(),
    // The document core stats through this; answer from the mocked fs.stat.
    statResolvedFile: jest.fn(async (resolved: { absolutePath?: string }) => {
      if (!resolved.absolutePath) return null;
      try {
        const stats = await jest.requireMock<typeof import('fs/promises')>('fs/promises').stat(resolved.absolutePath);
        return { isFile: stats.isFile(), size: 0, mtime: new Date(0) };
      } catch {
        return null;
      }
    }),
    PathResolutionError,
    findUniqueMatch: jest.fn(),
    findAllMatches: jest.fn(),
    reindexSingleFile: jest.fn().mockResolvedValue(undefined),
    parseFrontmatter: jest.fn(),
    updateFrontmatterInContent: jest.fn(),
    findHeadingSection: jest.fn(),
    readHeadingContent: jest.fn(),
    replaceHeadingContent: jest.fn(),
  };
});

jest.mock('@/lib/doc-edit/mime-registry', () => ({
  detectMimeFromExtension: jest.fn(),
  isJsonFamily: jest.fn(),
  isJsonMime: jest.fn(),
  isJsonlMime: jest.fn(),
  parseContent: jest.fn(),
  serializeContent: jest.fn(),
  validateJson: jest.fn(),
}));

jest.mock('@/lib/mount-index/database-store', () => ({
  databaseDocumentExists: jest.fn(),
  databaseFolderExists: jest.fn(),
  deleteDatabaseDocument: jest.fn(),
  moveDatabaseDocument: jest.fn(),
  createDatabaseFolder: jest.fn(),
  deleteDatabaseFolder: jest.fn(),
  moveDatabaseFolder: jest.fn(),
  listDatabaseFiles: jest.fn(),
}));

jest.mock('@/lib/database/repositories', () => ({
  getRepositories: jest.fn().mockReturnValue({
    chats: { findById: jest.fn().mockResolvedValue(null) },
    characters: { findById: jest.fn().mockResolvedValue(null), findByStorePointerRaw: jest.fn().mockResolvedValue(null) },
    // The destinations are there. A source has no row, or its folder would be looked for on disk.
    docMountPoints: { findById: jest.fn(async (id: string) => (id === 'mp-source' ? null : { id, name: 'Lore', mountType: 'database', enabled: true, scanStatus: 'idle', conversionStatus: 'idle' })), refreshStats: jest.fn() },
    docMountFileLinks: { findByMountPointAndPath: jest.fn().mockResolvedValue(null), findByMountPointId: jest.fn().mockResolvedValue([]) },
    projectDocMountLinks: { findByProjectId: jest.fn().mockResolvedValue([]) },
  }),
}));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(undefined),
}));

// What closes the source is asked of the store itself; the integration suite covers it.
jest.mock('@/lib/mount-index/file-ops', () => ({
  ...jest.requireActual('@/lib/mount-index/file-ops'),
  closingPolicyOf: jest.fn(async () => ({ embed: true, characterRead: true, characterWrite: true })),
}));

jest.mock('@/lib/mount-index/blob-transcode', () => ({
  transcodeToWebP: jest.fn(),
  normaliseBlobRelativePath: jest.fn(),
}));

jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianOpenAnnouncement: jest.fn(),
  postLibrarianDeleteAnnouncement: jest.fn(),
  postLibrarianFolderCreatedAnnouncement: jest.fn(),
  postLibrarianFolderDeletedAnnouncement: jest.fn(),
  postLibrarianWriteAnnouncement: jest.fn(),
  postLibrarianMoveAnnouncement: jest.fn(),
  postLibrarianCopyAnnouncement: jest.fn(),
  postLibrarianBlobWriteAnnouncement: jest.fn(),
  contentHiddenFromCharacters: jest.fn(() => false),
  documentHiddenFromCharacters: jest.fn(async () => false),
}));

jest.mock('fs/promises', () => ({
  stat: jest.fn(),
  mkdir: jest.fn(),
  rename: jest.fn(),
  unlink: jest.fn(),
  readFile: jest.fn(),
  writeFile: jest.fn(),
  access: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Module under test and its mocked deps
// ---------------------------------------------------------------------------

import {
  DOC_EDIT_TOOL_NAMES,
  isDocEditTool,
  executeDocEditTool,
} from '@/lib/tools/handlers/doc-edit-handler';
import {
  resolveDocEditPath,
  readFileWithMtime,
  writeFileWithMtimeCheck,
  isTextFile,
} from '@/lib/doc-edit';
import {
  databaseDocumentExists,
  databaseFolderExists,
} from '@/lib/mount-index/database-store';
import { postLibrarianCopyAnnouncement } from '@/lib/services/librarian-notifications/writer';
import * as fsPromises from 'fs/promises';
import { validateDocCopyFileInput } from '@/lib/tools/doc-copy-file-tool';

const mockResolveDocEditPath = resolveDocEditPath as jest.Mock;
const mockReadFileWithMtime = readFileWithMtime as jest.Mock;
const mockWriteFileWithMtimeCheck = writeFileWithMtimeCheck as jest.Mock;
const mockIsTextFile = isTextFile as jest.Mock;
const mockDatabaseDocumentExists = databaseDocumentExists as jest.Mock;
const mockDatabaseFolderExists = databaseFolderExists as jest.Mock;
const mockStat = fsPromises.stat as jest.Mock;

// Helpers for building a minimal filesystem-mount ResolvedPath.
function fsResolved(opts: {
  mountPointId: string;
  mountPointName?: string;
  relativePath: string;
  basePath?: string;
}) {
  const basePath = opts.basePath ?? `/mnt/${opts.mountPointId}`;
  return {
    absolutePath: `${basePath}/${opts.relativePath}`.replace(/\/+/g, '/'),
    scope: 'document_store' as const,
    mountPointId: opts.mountPointId,
    mountPointName: opts.mountPointName ?? opts.mountPointId,
    mountType: 'filesystem' as const,
    basePath,
    relativePath: opts.relativePath,
  };
}

const context = {
  chatId: 'chat-1',
  userId: 'user-1',
  projectId: 'project-1',
  characterId: 'char-1',
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('doc_copy_file handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // The doc-edit handlers (and the policy gates) read getRepositories from
    // the factory; point it at the same mock object this suite configures.
    const { getRepositories } = jest.requireMock('@/lib/database/repositories');
    jest.requireMock('@/lib/repositories/factory').getRepositories.mockReturnValue(getRepositories());
    // Default: path looks text-y.
    mockIsTextFile.mockReturnValue(true);
    // Default: no filesystem stat succeeds (nothing exists) unless a test overrides.
    mockStat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    // Default: no DB rows exist.
    mockDatabaseDocumentExists.mockResolvedValue(false);
    mockDatabaseFolderExists.mockResolvedValue(false);
  });

  describe('registration', () => {
    it('is listed in DOC_EDIT_TOOL_NAMES', () => {
      expect(DOC_EDIT_TOOL_NAMES.has('doc_copy_file')).toBe(true);
    });

    it('is recognized by isDocEditTool', () => {
      expect(isDocEditTool('doc_copy_file')).toBe(true);
    });
  });

  describe('input validator', () => {
    it('accepts well-formed input', () => {
      expect(
        validateDocCopyFileInput({
          source_mount_point: 'alpha',
          source_path: 'notes.md',
          dest_mount_point: 'beta',
          dest_path: 'notes.md',
        }),
      ).not.toBeNull();
    });

    it('allows empty dest_path (means "dest root")', () => {
      expect(
        validateDocCopyFileInput({
          source_mount_point: 'alpha',
          source_path: 'notes.md',
          dest_mount_point: 'beta',
          dest_path: '',
        }),
      ).not.toBeNull();
    });

    it('rejects missing source_mount_point', () => {
      expect(
        validateDocCopyFileInput({
          source_path: 'notes.md',
          dest_mount_point: 'beta',
          dest_path: '',
        }),
      ).toBeNull();
    });

    it('rejects non-string source_path', () => {
      expect(
        validateDocCopyFileInput({
          source_mount_point: 'alpha',
          source_path: 42,
          dest_mount_point: 'beta',
          dest_path: '',
        }),
      ).toBeNull();
    });
  });

  describe('happy path: cross-store copy between filesystem mounts', () => {
    it('reads from source and writes to dest at the specified path', async () => {
      const source = fsResolved({ mountPointId: 'mp-source', relativePath: 'notes.md' });
      const dest = fsResolved({ mountPointId: 'mp-dest', relativePath: 'archive/notes.md' });

      // Two resolveDocEditPath calls: initial source, initial dest; handler may re-resolve dest.
      mockResolveDocEditPath
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(dest)
        .mockResolvedValueOnce(dest);

      // Source exists as a file.
      mockStat.mockImplementation((p: string) => {
        if (p === source.absolutePath) {
          return Promise.resolve({ isFile: () => true, isDirectory: () => false });
        }
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      });

      mockReadFileWithMtime.mockResolvedValue({ content: 'hello world', mtime: 111, size: 11 });
      mockWriteFileWithMtimeCheck.mockResolvedValue({ mtime: 222 });

      const result = await executeDocEditTool(
        'doc_copy_file',
        {
          source_mount_point: 'source',
          source_path: 'notes.md',
          dest_mount_point: 'dest',
          dest_path: 'archive/notes.md',
        },
        context,
      );

      expect(result.success).toBe(true);
      expect(mockReadFileWithMtime).toHaveBeenCalledWith(source);
      expect(mockWriteFileWithMtimeCheck).toHaveBeenCalledWith(dest, 'hello world', undefined, { createOnly: true, neverReplace: true });
      expect(postLibrarianCopyAnnouncement).toHaveBeenCalledTimes(1);
      const out = result.result as { dest_path: string; mtime: number };
      expect(out.dest_path).toBe('archive/notes.md');
      expect(out.mtime).toBe(222);
    });

    it('appends source basename when dest_path is an existing directory', async () => {
      const source = fsResolved({ mountPointId: 'mp-source', relativePath: 'notes.md' });
      const destDir = fsResolved({ mountPointId: 'mp-dest', relativePath: 'archive' });
      const destFile = fsResolved({ mountPointId: 'mp-dest', relativePath: 'archive/notes.md' });

      mockResolveDocEditPath
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(destDir)
        .mockResolvedValueOnce(destFile);

      mockStat.mockImplementation((p: string) => {
        if (p === source.absolutePath) {
          return Promise.resolve({ isFile: () => true, isDirectory: () => false });
        }
        if (p === destDir.absolutePath) {
          return Promise.resolve({ isFile: () => false, isDirectory: () => true });
        }
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      });

      mockReadFileWithMtime.mockResolvedValue({ content: 'hi', mtime: 1, size: 2 });
      mockWriteFileWithMtimeCheck.mockResolvedValue({ mtime: 2 });

      const result = await executeDocEditTool(
        'doc_copy_file',
        {
          source_mount_point: 'source',
          source_path: 'notes.md',
          dest_mount_point: 'dest',
          dest_path: 'archive',
        },
        context,
      );

      expect(result.success).toBe(true);
      // Third resolve should be for the appended path.
      const thirdCall = mockResolveDocEditPath.mock.calls[2];
      expect(thirdCall[1]).toBe('archive/notes.md');
      expect(mockWriteFileWithMtimeCheck).toHaveBeenCalledWith(destFile, 'hi', undefined, { createOnly: true, neverReplace: true });
    });

    it('uses source basename at dest root when dest_path is empty', async () => {
      const source = fsResolved({ mountPointId: 'mp-source', relativePath: 'sub/notes.md' });
      // Initial resolve uses "." as a safe proxy for empty input.
      const destRoot = fsResolved({ mountPointId: 'mp-dest', relativePath: '.' });
      const destFile = fsResolved({ mountPointId: 'mp-dest', relativePath: 'notes.md' });

      mockResolveDocEditPath
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(destRoot)
        .mockResolvedValueOnce(destFile);

      mockStat.mockImplementation((p: string) => {
        if (p === source.absolutePath) {
          return Promise.resolve({ isFile: () => true, isDirectory: () => false });
        }
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      });

      mockReadFileWithMtime.mockResolvedValue({ content: 'x', mtime: 1, size: 1 });
      mockWriteFileWithMtimeCheck.mockResolvedValue({ mtime: 2 });

      const result = await executeDocEditTool(
        'doc_copy_file',
        {
          source_mount_point: 'source',
          source_path: 'sub/notes.md',
          dest_mount_point: 'dest',
          dest_path: '',
        },
        context,
      );

      expect(result.success).toBe(true);
      const thirdCall = mockResolveDocEditPath.mock.calls[2];
      expect(thirdCall[1]).toBe('notes.md');
    });
  });

  describe('rejections', () => {
    it('rejects non-text source files', async () => {
      mockIsTextFile.mockReturnValue(false);
      const result = await executeDocEditTool(
        'doc_copy_file',
        {
          source_mount_point: 'source',
          source_path: 'picture.webp',
          dest_mount_point: 'dest',
          dest_path: 'picture.webp',
        },
        context,
      );
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/text files only/i);
      expect(mockResolveDocEditPath).not.toHaveBeenCalled();
    });

    it('rejects when source and destination resolve to the same mountPointId', async () => {
      const source = fsResolved({ mountPointId: 'mp-same', mountPointName: 'Alpha', relativePath: 'a.md' });
      const dest = fsResolved({ mountPointId: 'mp-same', mountPointName: 'Alpha', relativePath: 'b.md' });
      mockStat.mockResolvedValue({ isDirectory: () => false, isFile: () => true });

      mockResolveDocEditPath
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(dest);

      const result = await executeDocEditTool(
        'doc_copy_file',
        {
          source_mount_point: 'Alpha',
          source_path: 'a.md',
          dest_mount_point: 'alpha',
          dest_path: 'b.md',
        },
        context,
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/different document stores/i);
      expect(mockReadFileWithMtime).not.toHaveBeenCalled();
      expect(mockWriteFileWithMtimeCheck).not.toHaveBeenCalled();
    });

    it('refuses when destination file already exists', async () => {
      const source = fsResolved({ mountPointId: 'mp-source', relativePath: 'notes.md' });
      const dest = fsResolved({ mountPointId: 'mp-dest', relativePath: 'notes.md' });

      mockResolveDocEditPath
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(dest)
        .mockResolvedValueOnce(dest);

      mockStat.mockImplementation((p: string) => {
        if (p === source.absolutePath) {
          return Promise.resolve({ isFile: () => true, isDirectory: () => false });
        }
        if (p === dest.absolutePath) {
          // First call during dest-directory detection — returns file (not dir).
          // Second call during pre-existence check — returns file.
          return Promise.resolve({ isFile: () => true, isDirectory: () => false });
        }
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      });

      const result = await executeDocEditTool(
        'doc_copy_file',
        {
          source_mount_point: 'source',
          source_path: 'notes.md',
          dest_mount_point: 'dest',
          dest_path: 'notes.md',
        },
        context,
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/already exists/i);
      expect(mockWriteFileWithMtimeCheck).not.toHaveBeenCalled();
    });

    it('refuses, and announces nothing, when a file takes the destination before the copy is written (#1101)', async () => {
      const source = fsResolved({ mountPointId: 'mp-source', relativePath: 'notes.md' });
      const dest = fsResolved({ mountPointId: 'mp-dest', relativePath: 'notes.md' });
      mockResolveDocEditPath
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(dest)
        .mockResolvedValueOnce(dest);
      mockStat.mockImplementation((p: string) => p === source.absolutePath
        ? Promise.resolve({ isFile: () => true, isDirectory: () => false })
        : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })));
      mockReadFileWithMtime.mockResolvedValue({ content: 'text', mtime: 1, size: 4 });
      mockWriteFileWithMtimeCheck.mockRejectedValueOnce(
        Object.assign(new Error('Something is already at notes.md; nothing was written.'), { code: 'PATH_TAKEN' }),
      );

      const result = await executeDocEditTool(
        'doc_copy_file',
        { source_mount_point: 'source', source_path: 'notes.md', dest_mount_point: 'dest', dest_path: 'notes.md' },
        context,
      );

      expect(result).toMatchObject({ success: false, error: expect.stringMatching(/^Destination already exists: notes\.md\./) });
      expect(postLibrarianCopyAnnouncement).not.toHaveBeenCalled();
    });

    it('refuses a destination path that an uploaded blob holds', async () => {
      // A blob is not a document, so a document-only probe calls its path free;
      // the store's link row is what says the path is taken.
      const source = fsResolved({ mountPointId: 'mp-source', relativePath: 'notes.md' });
      const dest = {
        absolutePath: '',
        scope: 'document_store' as const,
        mountPointId: 'mp-dest',
        mountPointName: 'Archive',
        mountType: 'database' as const,
        relativePath: 'notes.md',
      };

      mockResolveDocEditPath
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(dest)
        .mockResolvedValueOnce(dest);
      mockStat.mockImplementation((p: string) => {
        if (p === source.absolutePath) {
          return Promise.resolve({ isDirectory: () => false, isFile: () => true });
        }
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      });
      mockReadFileWithMtime.mockResolvedValue({ content: 'text', mtime: 1, size: 4 });
      mockWriteFileWithMtimeCheck.mockResolvedValue({ mtime: 2 });
      const links = jest.requireMock('@/lib/database/repositories').getRepositories().docMountFileLinks;
      links.findByMountPointAndPath.mockImplementation(async (mountPointId: string, relativePath: string) =>
        mountPointId === 'mp-dest' && relativePath === 'notes.md'
          ? { id: 'link-blob', fileId: 'file-blob', relativePath: 'notes.md', fileType: 'blob' }
          : null);

      try {
        const result = await executeDocEditTool(
          'doc_copy_file',
          {
            source_mount_point: 'mp-source',
            source_path: 'notes.md',
            dest_mount_point: 'mp-dest',
            dest_path: 'notes.md',
          },
          context,
        );

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/already exists/i);
        expect(mockWriteFileWithMtimeCheck).not.toHaveBeenCalled();
      } finally {
        links.findByMountPointAndPath.mockResolvedValue(null);
      }
    });

    it('refuses when source file does not exist', async () => {
      const source = fsResolved({ mountPointId: 'mp-source', relativePath: 'missing.md' });
      const dest = fsResolved({ mountPointId: 'mp-dest', relativePath: 'missing.md' });

      mockResolveDocEditPath
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(dest)
        .mockResolvedValueOnce(dest);

      // Nothing stats successfully and nothing reads — source is missing.
      mockReadFileWithMtime.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      const result = await executeDocEditTool(
        'doc_copy_file',
        {
          source_mount_point: 'source',
          source_path: 'missing.md',
          dest_mount_point: 'dest',
          dest_path: 'missing.md',
        },
        context,
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/^File not found: /);
      expect(mockWriteFileWithMtimeCheck).not.toHaveBeenCalled();
    });
  });
});
