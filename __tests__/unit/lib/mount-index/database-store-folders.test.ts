/**
 * Unit tests for folder operations in lib/mount-index/database-store.ts
 *
 * Tests cover:
 * - createDatabaseFolder: idempotent folder creation
 * - deleteDatabaseFolder: empty folder deletion with NOT_EMPTY errors
 * - writeDatabaseDocument: auto-creates parent folders
 * - backfillFolderRowsForMountPoint: creates folders from existing documents/files
 *
 * Strategy: Mock getRepositories() to control folder/document/file state.
 * No real database or filesystem. A folder that is moved is in
 * __tests__/integration/lib/mount-index/folder-move-whole.integration.test.ts.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

// Mock logger
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn().mockReturnValue({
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

// Mock event emitters
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentWritten: jest.fn(),
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
}));

// Mock the chunker so writeDatabaseDocument's inline re-chunk is observable
// without a real database.
jest.mock('@/lib/doc-edit/reindex-file', () => ({
  reindexSingleFile: jest.fn().mockResolvedValue(undefined),
}));
const reindexSingleFileMock = jest.requireMock('@/lib/doc-edit/reindex-file')
  .reindexSingleFile as jest.Mock;

// Mock getRepositories - must be declared before usage
jest.mock('@/lib/repositories/factory');
const getRepositoriesMock = jest.requireMock('@/lib/repositories/factory').getRepositories as jest.Mock;

import {
  createDatabaseFolder,
  deleteDatabaseFolder,
  writeDatabaseDocument,
  backfillFolderRowsForMountPoint,
  DatabaseStoreError,
} from '@/lib/mount-index/database-store';

const MOUNT_ID = 'mount-001';

interface MockRepos {
  docMountPoints: {
    findById: jest.Mock;
  };
  docMountFolders: {
    findByMountPointAndPath: jest.Mock;
    findChildren: jest.Mock;
    findByMountPointId: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  docMountDocuments: {
    findByMountPointAndPath: jest.Mock;
    findByMountPointId: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  docMountFiles: {
    findByMountPointAndPath: jest.Mock;
    findByMountPointId: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  docMountFileLinks: {
    findShutStoreOfHardLink: () => Promise<null>;
    findByMountPointAndPath: jest.Mock;
    findByMountPointId: jest.Mock;
    update: jest.Mock;
    moveLink: jest.Mock;
    deleteWithGC: jest.Mock;
    linkDocumentContent: jest.Mock;
    linkBlobContent: jest.Mock;
    linkFilesystemFile: jest.Mock;
  };
  docMountChunks: {
    deleteByLinkId: jest.Mock;
  };
  docMountBlobs: {
    listByMountPoint: jest.Mock;
  };
}

function createMockRepos(): MockRepos {
  return {
    docMountFolders: {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
      findChildren: jest.fn().mockResolvedValue([]),
      findByMountPointId: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    docMountDocuments: {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
      findByMountPointId: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
    },
    docMountFiles: {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
      findByMountPointId: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    // The writers' guard reads the store before every change (#424).
    docMountPoints: { findById: jest.fn(async (id: string) => ({ id, name: 'Store', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle' })) },
    docMountFileLinks: {
      findShutStoreOfHardLink: async () => null,
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
      findByMountPointId: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      moveLink: jest.fn(),
      deleteWithGC: jest.fn().mockResolvedValue({ fileId: null, fileGC: false }),
      linkDocumentContent: jest.fn().mockImplementation(async (input) => ({
        link: { id: 'link-mock', fileId: 'file-mock', ...input },
        file: { id: 'file-mock' },
        documentId: 'doc-mock',
      })),
      linkBlobContent: jest.fn().mockImplementation(async (input) => ({
        link: { id: 'link-mock', fileId: 'file-mock', ...input },
        file: { id: 'file-mock' },
        blobId: 'blob-mock',
      })),
      linkFilesystemFile: jest.fn().mockImplementation(async (input) => ({
        id: 'link-mock',
        fileId: 'file-mock',
        ...input,
      })),
    },
    docMountChunks: {
      deleteByLinkId: jest.fn(),
    },
    docMountBlobs: {
      listByMountPoint: jest.fn().mockResolvedValue([]),
    },
  };
}

describe('database-store folder operations', () => {
  let repos: MockRepos;

  beforeEach(() => {
    jest.clearAllMocks();
    repos = createMockRepos();
    getRepositoriesMock.mockReturnValue(repos);
  });

  // =========================================================================
  // createDatabaseFolder
  // =========================================================================

  describe('createDatabaseFolder', () => {
    it('creates a folder with nested path', async () => {
      let folderCounter = 0;

      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(null);

      repos.docMountFolders.create.mockImplementation(async (data) => {
        folderCounter++;
        return {
          id: `folder-${folderCounter}`,
          ...data,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      });

      const result = await createDatabaseFolder(MOUNT_ID, 'a/b/c');

      expect(result.path).toBe('a/b/c');
      expect(result.folderId).toBeDefined();
      expect(repos.docMountFolders.create).toHaveBeenCalledTimes(3);
    });

    it('is idempotent on repeated calls', async () => {
      const mockFolder = {
        id: 'folder-001',
        path: 'a/b',
        mountPointId: MOUNT_ID,
        parentId: 'folder-a',
        name: 'b',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(mockFolder);

      const result1 = await createDatabaseFolder(MOUNT_ID, 'a/b');
      const result2 = await createDatabaseFolder(MOUNT_ID, 'a/b');

      expect(result1.path).toBe('a/b');
      expect(result2.path).toBe('a/b');
      expect(repos.docMountFolders.create).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // deleteDatabaseFolder
  // =========================================================================

  describe('deleteDatabaseFolder', () => {
    it('deletes an empty folder', async () => {
      const mockFolder = {
        id: 'folder-001',
        path: 'temp',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'temp',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(mockFolder);
      repos.docMountFolders.findChildren.mockResolvedValue([]);
      repos.docMountDocuments.findByMountPointId.mockResolvedValue([]);
      repos.docMountFiles.findByMountPointId.mockResolvedValue([]);
      repos.docMountFolders.delete.mockResolvedValue(true);

      const result = await deleteDatabaseFolder(MOUNT_ID, 'temp');

      expect(result.deleted).toBe(true);
      expect(repos.docMountFolders.delete).toHaveBeenCalledWith('folder-001');
    });

    it('rejects deletion of non-empty folder', async () => {
      const mockFolder = {
        id: 'folder-001',
        path: 'data',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'data',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const childFolder = {
        id: 'folder-002',
        path: 'data/subdir',
        mountPointId: MOUNT_ID,
        parentId: 'folder-001',
        name: 'subdir',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(mockFolder);
      repos.docMountFolders.findChildren.mockResolvedValue([childFolder]);

      const error = await deleteDatabaseFolder(MOUNT_ID, 'data').catch(e => e);
      expect(error).toBeInstanceOf(DatabaseStoreError);
      expect(error.code).toBe('NOT_EMPTY');
      expect(repos.docMountFolders.delete).not.toHaveBeenCalled();
    });

    it('rejects deletion when folder contains documents', async () => {
      const mockFolder = {
        id: 'folder-001',
        path: 'data',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'data',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(mockFolder);
      repos.docMountFolders.findChildren.mockResolvedValue([]);
      // folderHasContents walks docMountFileLinks post-refactor; the test
      // simulates one document at this folder.
      repos.docMountFileLinks.findByMountPointId.mockResolvedValue([
        {
          id: 'link-001',
          fileId: 'file-001',
          folderId: 'folder-001',
          relativePath: 'data/note.md',
          mountPointId: MOUNT_ID,
          fileName: 'note.md',
          fileType: 'markdown',
        },
      ]);

      const error = await deleteDatabaseFolder(MOUNT_ID, 'data').catch(e => e);
      expect(error).toBeInstanceOf(DatabaseStoreError);
      expect(error.code).toBe('NOT_EMPTY');
    });

    it('throws NOT_FOUND when folder does not exist', async () => {
      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(null);

      await expect(deleteDatabaseFolder(MOUNT_ID, 'missing')).rejects.toThrow(
        /Folder not found/
      );
    });
  });

  // =========================================================================
  // writeDatabaseDocument (folder auto-creation)
  // =========================================================================

  describe('writeDatabaseDocument', () => {
    it('auto-creates parent folders when writing', async () => {
      repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(null);

      let folderCreateCount = 0;
      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(null);
      repos.docMountFolders.create.mockImplementation(async (data) => {
        folderCreateCount++;
        return {
          id: `folder-${folderCreateCount}`,
          ...data,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      });

      await writeDatabaseDocument(MOUNT_ID, 'a/b/note.md', 'hello');

      // Should have created 'a' and 'a/b' folders
      expect(repos.docMountFolders.create).toHaveBeenCalledTimes(2);

      // Should have written the document via the new high-level helper
      expect(repos.docMountFileLinks.linkDocumentContent).toHaveBeenCalledWith(
        expect.objectContaining({
          relativePath: 'a/b/note.md',
          folderId: 'folder-2',
        })
      );
    });

    it('sets folderId to null for root-level documents', async () => {
      repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(null);

      await writeDatabaseDocument(MOUNT_ID, 'note.md', 'hello');

      expect(repos.docMountFileLinks.linkDocumentContent).toHaveBeenCalledWith(
        expect.objectContaining({
          relativePath: 'note.md',
          folderId: null,
        })
      );
    });

    it('hands back the modification time it stored', async () => {
      // The time a caller is given is the one it must present to save again.
      // The link writer stamped its own clock, a moment after this one, so a
      // second save with the mtime just returned was refused as a conflict.
      repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(null);

      const { mtime } = await writeDatabaseDocument(MOUNT_ID, 'note.md', 'hello');

      const written = repos.docMountFileLinks.linkDocumentContent.mock.calls[0][0];
      expect(typeof written.lastModified).toBe('string');
      expect(new Date(written.lastModified).getTime()).toBe(mtime);
    });

    it('chunks the document inline on a parent write (so it is searchable without a rescan)', async () => {
      repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(null);
      delete process.env.QUILLTAP_JOB_CHILD;
      reindexSingleFileMock.mockClear();

      await writeDatabaseDocument(MOUNT_ID, 'note.md', 'hello');

      expect(reindexSingleFileMock).toHaveBeenCalledWith(MOUNT_ID, 'note.md', '');
    });

    it('does NOT chunk inline inside the forked job child (buffered write, no read-your-writes)', async () => {
      repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(null);
      reindexSingleFileMock.mockClear();
      process.env.QUILLTAP_JOB_CHILD = '1';
      try {
        await writeDatabaseDocument(MOUNT_ID, 'note.md', 'hello');
        expect(reindexSingleFileMock).not.toHaveBeenCalled();
      } finally {
        delete process.env.QUILLTAP_JOB_CHILD;
      }
    });
  });

  // =========================================================================
  // backfillFolderRowsForMountPoint
  // =========================================================================

  describe('backfillFolderRowsForMountPoint', () => {
    it('creates folder rows from existing documents', async () => {
      // After the content/link split, folder membership lives on links;
      // backfill walks the link table once for docs and blobs alike.
      const link = {
        id: 'link-001',
        fileId: 'file-001',
        folderId: null,
        relativePath: 'a/b/note.md',
        mountPointId: MOUNT_ID,
        fileName: 'note.md',
        fileType: 'markdown',
      };

      repos.docMountFileLinks.findByMountPointId.mockResolvedValue([link]);

      let folderCreateCount = 0;
      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(null);
      repos.docMountFolders.create.mockImplementation(async (data) => {
        folderCreateCount++;
        return {
          id: `folder-${folderCreateCount}`,
          ...data,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      });

      const result = await backfillFolderRowsForMountPoint(MOUNT_ID);

      expect(result.foldersCreated).toBeGreaterThan(0);
      expect(result.filesUpdated).toBe(1);
      expect(repos.docMountFileLinks.update).toHaveBeenCalledWith(
        'link-001',
        expect.objectContaining({
          folderId: expect.any(String),
        })
      );
    });

    it('creates multiple folder levels for nested documents', async () => {
      const links = [
        {
          id: 'link-1',
          fileId: 'file-1',
          folderId: null,
          relativePath: 'x/y/z/file1.md',
          mountPointId: MOUNT_ID,
          fileName: 'file1.md',
          fileType: 'markdown',
        },
        {
          id: 'link-2',
          fileId: 'file-2',
          folderId: null,
          relativePath: 'x/y/file2.md',
          mountPointId: MOUNT_ID,
          fileName: 'file2.md',
          fileType: 'markdown',
        },
      ];

      repos.docMountFileLinks.findByMountPointId.mockResolvedValue(links);

      let folderCounter = 0;
      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(null);
      repos.docMountFolders.create.mockImplementation(async (data) => {
        folderCounter++;
        return {
          id: `folder-${folderCounter}`,
          ...data,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      });

      const result = await backfillFolderRowsForMountPoint(MOUNT_ID);

      expect(result.foldersCreated).toBeGreaterThanOrEqual(2);
      expect(result.filesUpdated).toBe(2);
    });
  });
});
