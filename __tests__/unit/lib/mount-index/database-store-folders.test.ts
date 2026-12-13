/**
 * Unit tests for folder operations in lib/mount-index/database-store.ts
 *
 * Tests cover:
 * - createDatabaseFolder: idempotent folder creation
 * - deleteDatabaseFolder: empty folder deletion with NOT_EMPTY errors
 * - moveDatabaseFolder: folder relocation with descendant path updates
 * - writeDatabaseDocument: auto-creates parent folders
 * - backfillFolderRowsForMountPoint: creates folders from existing documents/files
 *
 * Strategy: Mock getRepositories() to control folder/document/file state.
 * Track event emissions via mock. No real database or filesystem.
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
  moveDatabaseFolder,
  writeDatabaseDocument,
  backfillFolderRowsForMountPoint,
  DatabaseStoreError,
} from '@/lib/mount-index/database-store';
import {
  emitDocumentWritten,
  emitDocumentMoved,
} from '@/lib/mount-index/db-store-events';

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
    deleteByFileId: jest.Mock;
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
      deleteByFileId: jest.fn(),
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
  // moveDatabaseFolder
  // =========================================================================

  describe('moveDatabaseFolder', () => {
    it('moves a folder and updates descendant paths', async () => {
      const sourceFolder = {
        id: 'folder-a',
        path: 'old',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'old',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const destParentFolder = {
        id: 'folder-parent',
        path: 'parent',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'parent',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const descendantFolder = {
        id: 'folder-desc',
        path: 'old/subdir',
        mountPointId: MOUNT_ID,
        parentId: 'folder-a',
        name: 'subdir',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      repos.docMountFolders.findByMountPointAndPath.mockImplementation(
        async (mpId, path) => {
          if (path === 'old') return sourceFolder;
          if (path === 'parent') return destParentFolder;
          if (path === 'new') return null;
          return null;
        }
      );

      repos.docMountFolders.findByMountPointId.mockResolvedValue([
        sourceFolder,
        descendantFolder,
      ]);

      repos.docMountDocuments.findByMountPointId.mockResolvedValue([]);
      repos.docMountFiles.findByMountPointId.mockResolvedValue([]);
      repos.docMountBlobs.listByMountPoint.mockResolvedValue([]);

      await moveDatabaseFolder(MOUNT_ID, 'old', 'parent/new');

      // Verify source folder was updated
      expect(repos.docMountFolders.update).toHaveBeenCalledWith(
        'folder-a',
        expect.objectContaining({
          name: 'new',
          path: 'parent/new',
        })
      );

      // Verify descendant path was updated
      expect(repos.docMountFolders.update).toHaveBeenCalledWith(
        'folder-desc',
        expect.objectContaining({
          path: 'parent/new/subdir',
        })
      );
    });

    it('updates document paths when folder is moved', async () => {
      const sourceFolder = {
        id: 'folder-src',
        path: 'old',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'old',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // After the content/link split, move walks the link table directly
      // and rewrites each link's relativePath + folderId.
      const link = {
        id: 'link-001',
        fileId: 'file-001',
        folderId: 'folder-src',
        relativePath: 'old/note.md',
        mountPointId: MOUNT_ID,
        fileName: 'note.md',
        fileType: 'markdown',
      };

      repos.docMountFolders.findByMountPointAndPath.mockImplementation(
        async (mpId, path) => {
          if (path === 'old') return sourceFolder;
          if (path === 'new') return null;
          return null;
        }
      );

      repos.docMountFolders.findByMountPointId.mockResolvedValue([sourceFolder]);
      repos.docMountFileLinks.findByMountPointId.mockResolvedValue([link]);

      await moveDatabaseFolder(MOUNT_ID, 'old', 'new');

      // The link moves through moveLink, which re-derives its policy from
      // the new path; a raw update of the path would skip that.
      expect(repos.docMountFileLinks.moveLink).toHaveBeenCalledWith('link-001', {
        mountPointId: MOUNT_ID,
        relativePath: 'new/note.md',
        fileName: 'note.md',
        folderId: null,
      });
      expect(repos.docMountFileLinks.update).not.toHaveBeenCalled();

      // Verify event was emitted
      expect(emitDocumentMoved).toHaveBeenCalledWith(
        expect.objectContaining({
          mountPointId: MOUNT_ID,
          fromRelativePath: 'old/note.md',
          toRelativePath: 'new/note.md',
        })
      );
    });

    it('renames contained blob paths when folder is moved', async () => {
      const sourceFolder = {
        id: 'folder-src',
        path: 'uploads',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'uploads',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Blob link in the source folder. Post-refactor blobs are content-
      // addressable; the path moves with the link, not the blob row.
      const blobLink = {
        id: 'link-blob',
        fileId: 'file-blob',
        folderId: 'folder-src',
        relativePath: 'uploads/portrait.webp',
        mountPointId: MOUNT_ID,
        fileName: 'portrait.webp',
        fileType: 'blob',
      };

      repos.docMountFolders.findByMountPointAndPath.mockImplementation(
        async (_mpId, folderPath) => {
          if (folderPath === 'uploads') return sourceFolder;
          if (folderPath === 'archive') return null;
          return null;
        }
      );

      repos.docMountFolders.findByMountPointId.mockResolvedValue([sourceFolder]);
      repos.docMountFileLinks.findByMountPointId.mockResolvedValue([blobLink]);

      await moveDatabaseFolder(MOUNT_ID, 'uploads', 'archive');

      expect(repos.docMountFileLinks.moveLink).toHaveBeenCalledWith(
        'link-blob',
        expect.objectContaining({
          relativePath: 'archive/portrait.webp',
          fileName: 'portrait.webp',
        })
      );
    });

    it('rejects move with CONFLICT when destination exists', async () => {
      const sourceFolder = {
        id: 'folder-src',
        path: 'src',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'src',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const destFolder = {
        id: 'folder-dest',
        path: 'dest',
        mountPointId: MOUNT_ID,
        parentId: null,
        name: 'dest',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      repos.docMountFolders.findByMountPointAndPath.mockImplementation(
        async (mpId, path) => {
          if (path === 'src') return sourceFolder;
          if (path === 'dest') return destFolder;
          return null;
        }
      );

      await expect(moveDatabaseFolder(MOUNT_ID, 'src', 'dest')).rejects.toThrow(
        DatabaseStoreError
      );
    });

    it('throws NOT_FOUND when source folder does not exist', async () => {
      repos.docMountFolders.findByMountPointAndPath.mockResolvedValue(null);

      await expect(moveDatabaseFolder(MOUNT_ID, 'missing', 'new')).rejects.toThrow(
        /Source folder not found/
      );
    });

    it('refuses to move a folder inside itself, in any casing', async () => {
      // The destination's parent would be the folder being moved: the row
      // became its own parent and its subtree left every listing.
      const sourceFolder = { id: 'folder-src', path: 'Lore', mountPointId: MOUNT_ID, parentId: null, name: 'Lore' };
      repos.docMountFolders.findByMountPointAndPath.mockImplementation(
        async (_mpId: string, p: string) => (p.toLowerCase() === 'lore' ? sourceFolder : null)
      );

      for (const dest of ['Lore/Archive', 'lore/archive/deeper']) {
        await expect(moveDatabaseFolder(MOUNT_ID, 'Lore', dest)).rejects.toMatchObject({
          name: 'DatabaseStoreError',
          code: 'INVALID',
        });
      }
      expect(repos.docMountFolders.update).not.toHaveBeenCalled();
      expect(repos.docMountFileLinks.moveLink).not.toHaveBeenCalled();
    });

    it('still allows a sibling whose name merely starts with the folder name', async () => {
      const sourceFolder = { id: 'folder-src', path: 'Lore', mountPointId: MOUNT_ID, parentId: null, name: 'Lore' };
      repos.docMountFolders.findByMountPointAndPath.mockImplementation(
        async (_mpId: string, p: string) => (p === 'Lore' ? sourceFolder : null)
      );
      repos.docMountFolders.findByMountPointId.mockResolvedValue([sourceFolder]);

      await moveDatabaseFolder(MOUNT_ID, 'Lore', 'Lore-old');

      expect(repos.docMountFolders.update).toHaveBeenCalledWith(
        'folder-src',
        expect.objectContaining({ path: 'Lore-old', name: 'Lore-old' })
      );
    });

    it('refuses the store root as a destination', async () => {
      const sourceFolder = { id: 'folder-src', path: 'Lore', mountPointId: MOUNT_ID, parentId: null, name: 'Lore' };
      repos.docMountFolders.findByMountPointAndPath.mockImplementation(
        async (_mpId: string, p: string) => (p === 'Lore' ? sourceFolder : null)
      );

      await expect(moveDatabaseFolder(MOUNT_ID, 'Lore', '/')).rejects.toMatchObject({ code: 'INVALID' });
      expect(repos.docMountFolders.update).not.toHaveBeenCalled();
    });

    it('takes along rows whose stored path is cased differently from the folder', async () => {
      // The store looks paths up without regard to ASCII case, so a file
      // written as `lore/notes.md` is in the folder `Lore`. A case-sensitive
      // prefix match left it behind under a folder that no longer existed.
      const sourceFolder = { id: 'folder-src', path: 'Lore', mountPointId: MOUNT_ID, parentId: null, name: 'Lore' };
      const subfolder = { id: 'folder-sub', path: 'lore/Places', mountPointId: MOUNT_ID, parentId: 'folder-src', name: 'Places' };
      const neighbour = { id: 'folder-n', path: 'Lorebook', mountPointId: MOUNT_ID, parentId: null, name: 'Lorebook' };
      const link = {
        id: 'link-001', fileId: 'file-001', folderId: 'folder-src', mountPointId: MOUNT_ID,
        relativePath: 'lore/notes.md', fileName: 'notes.md', fileType: 'markdown',
      };
      const neighbourLink = {
        id: 'link-002', fileId: 'file-002', folderId: 'folder-n', mountPointId: MOUNT_ID,
        relativePath: 'Lorebook/index.md', fileName: 'index.md', fileType: 'markdown',
      };
      repos.docMountFolders.findByMountPointAndPath.mockImplementation(
        async (_mpId: string, p: string) => (p === 'Lore' ? sourceFolder : null)
      );
      repos.docMountFolders.findByMountPointId.mockResolvedValue([sourceFolder, subfolder, neighbour]);
      repos.docMountFileLinks.findByMountPointId.mockResolvedValue([link, neighbourLink]);

      await moveDatabaseFolder(MOUNT_ID, 'Lore', 'Canon');

      expect(repos.docMountFolders.update).toHaveBeenCalledWith('folder-sub', { path: 'Canon/Places' });
      expect(repos.docMountFolders.update).not.toHaveBeenCalledWith('folder-n', expect.anything());
      expect(repos.docMountFileLinks.moveLink).toHaveBeenCalledTimes(1);
      expect(repos.docMountFileLinks.moveLink).toHaveBeenCalledWith(
        'link-001',
        expect.objectContaining({ relativePath: 'Canon/notes.md', fileName: 'notes.md' })
      );
      expect(emitDocumentMoved).toHaveBeenCalledWith(
        expect.objectContaining({ fromRelativePath: 'lore/notes.md', toRelativePath: 'Canon/notes.md' })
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
