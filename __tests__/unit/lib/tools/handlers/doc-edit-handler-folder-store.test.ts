/**
 * The doc tools' folder handlers on a folder-backed store go through the
 * store's folder doors (`lib/mount-index/folder-ops.ts`), not raw `fs`.
 *
 * `doc_move_folder` used to `fs.rename` the directory and leave every folder
 * row and link at the old path, so the watcher re-added the files as new
 * (captions, link ids and embeddings lost); `doc_delete_folder` left the
 * folder row listed until a scan; `doc_create_folder` would `mkdir -p` into a
 * store whose folder was missing. Raw `fs` stays only for a project's legacy
 * directory, which is in no store.
 */


jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}))

jest.mock('@/lib/doc-edit', () => {
  class PathResolutionError extends Error {
    code: string
    constructor(message: string, code: string) {
      super(message)
      this.name = 'PathResolutionError'
      this.code = code
    }
  }

  return {
    resolveDocEditPath: jest.fn(),
    assertDiskEntryInStore: jest.fn(),
    moveResolvedFolder: jest.fn(),
    readFileWithMtime: jest.fn(),
    writeFileWithMtimeCheck: jest.fn(),
    getAccessibleMountPoints: jest.fn().mockResolvedValue([]),
    isTextFile: jest.fn().mockReturnValue(true),
    PathResolutionError,
    findUniqueMatch: jest.fn(),
    findAllMatches: jest.fn(),
    reindexSingleFile: jest.fn(),
    statResolvedFile: jest.fn().mockResolvedValue({ isFile: false }),
    parseFrontmatter: jest.fn(),
    updateFrontmatterInContent: jest.fn(),
    findHeadingSection: jest.fn(),
    readHeadingContent: jest.fn(),
    replaceHeadingContent: jest.fn(),
    generateUnifiedDiff: jest.fn().mockReturnValue('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b'),
  }
})

jest.mock('@/lib/doc-edit/mime-registry', () => ({
  detectMimeFromExtension: jest.fn(),
  isJsonFamily: jest.fn().mockReturnValue(false),
  isJsonMime: jest.fn().mockReturnValue(false),
  isJsonlMime: jest.fn().mockReturnValue(false),
  parseContent: jest.fn(),
  serializeContent: jest.fn(),
  validateJson: jest.fn(),
}))

jest.mock('@/lib/mount-index/database-store', () => ({
  databaseDocumentExists: jest.fn().mockResolvedValue(true),
  databaseFolderExists: jest.fn().mockResolvedValue(false),
  deleteDatabaseDocument: jest.fn(),
  moveDatabaseDocument: jest.fn().mockResolvedValue(undefined),
  createDatabaseFolder: jest.fn(),
  deleteDatabaseFolder: jest.fn(),
  moveDatabaseFolder: jest.fn().mockResolvedValue(undefined),
  listDatabaseFiles: jest.fn(),
}))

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
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(),
}))

jest.mock('@/lib/file-storage/character-vault-bridge', () => ({
  getCharacterVaultStore: jest.fn(),
}))

jest.mock('@/lib/mount-index/blob-transcode', () => ({
  transcodeToWebP: jest.fn(),
  normaliseBlobRelativePath: jest.fn(),
}))

jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
}))

jest.mock('@/lib/mount-index/document-search', () => ({
  searchDocumentChunks: jest.fn(),
}))

jest.mock('fs/promises', () => ({
  stat: jest.fn(),
  mkdir: jest.fn(),
  rename: jest.fn(),
  unlink: jest.fn(),
  readFile: jest.fn(),
  writeFile: jest.fn(),
  access: jest.fn(),
  readdir: jest.fn(),
  rmdir: jest.fn(),
}))

jest.mock('@/lib/mount-index/folder-ops', () => ({
  createFolder: jest.fn(),
  deleteFolder: jest.fn(),
  moveFolder: jest.fn(),
  folderExists: jest.fn(),
}))

import fs from 'fs/promises'
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler'
import { moveResolvedFolder, PathResolutionError, resolveDocEditPath } from '@/lib/doc-edit'
import { getRepositories } from '@/lib/repositories/factory'
import { createFolder, deleteFolder, folderExists, moveFolder } from '@/lib/mount-index/folder-ops'
import { FileOpError } from '@/lib/mount-index/file-op-error'

const mockRepos = {
  chats: { findById: jest.fn().mockResolvedValue(null) },
  characters: { findById: jest.fn().mockResolvedValue(null), findByStorePointerRaw: jest.fn().mockResolvedValue(null) },
  projects: { findById: jest.fn().mockResolvedValue(null) },
  docMountPoints: { findAll: jest.fn().mockResolvedValue([]), findById: jest.fn().mockResolvedValue(null) },
  chatDocuments: {
    findByFilePath: jest.fn().mockResolvedValue([]),
    findUnderFolder: jest.fn().mockResolvedValue([]),
    update: jest.fn(),
  },
  docMountFileLinks: {
    findByMountPointAndPath: jest.fn().mockResolvedValue(null),
    findByMountPointId: jest.fn().mockResolvedValue([]),
  },
}

const context = { userId: 'user-1', chatId: 'chat-1', characterId: 'char-1' }

const inStore = (relativePath: string) => ({
  scope: 'document_store',
  mountType: 'filesystem',
  mountPointId: 'mp-fs',
  mountPointName: 'Shelf',
  relativePath,
  absolutePath: `/shelf/${relativePath}`,
})
const legacy = (relativePath: string) => ({
  scope: 'project',
  relativePath,
  absolutePath: `/files/p-1/${relativePath}`,
})
const DIR = { isDirectory: () => true }

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
  jest.mocked(fs.stat).mockResolvedValue(DIR as never)
  jest.mocked(folderExists).mockResolvedValue(true)
})

describe('doc_create_folder', () => {
  it('makes a folder in a folder-backed store through the store, never mkdir', async () => {
    jest.mocked(resolveDocEditPath).mockResolvedValue(inStore('Lore/Places') as never)

    const result = await executeDocEditTool('doc_create_folder', { mount_point: 'Shelf', path: 'Lore/Places' }, context)

    expect(result.success).toBe(true)
    expect(createFolder).toHaveBeenCalledWith({ mountPointId: 'mp-fs', relativePath: 'Lore/Places' })
    expect(fs.mkdir).not.toHaveBeenCalled()
  })

  it('reports the store\'s refusal when its folder cannot be reached', async () => {
    jest.mocked(resolveDocEditPath).mockResolvedValue(inStore('Lore') as never)
    jest.mocked(createFolder).mockRejectedValue(new FileOpError("The path '/Volumes/Notes' does not exist.", 'CONFLICT'))

    const result = await executeDocEditTool('doc_create_folder', { mount_point: 'Shelf', path: 'Lore' }, context)

    expect(result.success).toBe(false)
    expect(fs.mkdir).not.toHaveBeenCalled()
  })

  it('still makes a directory for a project\'s legacy directory', async () => {
    jest.mocked(resolveDocEditPath).mockResolvedValue(legacy('Lore') as never)

    const result = await executeDocEditTool('doc_create_folder', { scope: 'project', path: 'Lore' }, context)

    expect(result.success).toBe(true)
    expect(fs.mkdir).toHaveBeenCalledWith('/files/p-1/Lore', { recursive: true })
    expect(createFolder).not.toHaveBeenCalled()
  })
})

describe('doc_delete_folder', () => {
  it('deletes a folder in a folder-backed store through the store (directory and row together)', async () => {
    jest.mocked(resolveDocEditPath).mockResolvedValue(inStore('Lore') as never)

    const result = await executeDocEditTool('doc_delete_folder', { mount_point: 'Shelf', path: 'Lore' }, context)

    expect(result.success).toBe(true)
    expect(deleteFolder).toHaveBeenCalledWith({ mountPointId: 'mp-fs', relativePath: 'Lore' })
    expect(fs.rmdir).not.toHaveBeenCalled()
  })

  it('answers a non-empty folder as before', async () => {
    jest.mocked(resolveDocEditPath).mockResolvedValue(inStore('Lore') as never)
    jest.mocked(deleteFolder).mockRejectedValue(new FileOpError('Folder is not empty: Lore. Only empty folders can be deleted.', 'CONFLICT'))

    const result = await executeDocEditTool('doc_delete_folder', { mount_point: 'Shelf', path: 'Lore' }, context)

    expect(result.success).toBe(false)
    expect(result.error).toContain('Folder is not empty: Lore')
  })
})

describe('doc_move_folder', () => {
  it('moves a folder in a folder-backed store through the store, which carries its rows and links', async () => {
    jest.mocked(resolveDocEditPath)
      .mockResolvedValueOnce(inStore('Lore') as never)
      .mockResolvedValueOnce(inStore('Archive/Lore') as never)

    const result = await executeDocEditTool('doc_move_folder', { mount_point: 'Shelf', path: 'Lore', new_path: 'Archive/Lore' }, context)

    expect(result.success).toBe(true)
    expect(moveFolder).toHaveBeenCalledWith({
      mountPointId: 'mp-fs',
      fromPath: 'Lore',
      destMountPointId: 'mp-fs',
      toPath: 'Archive/Lore',
      chatId: 'chat-1',
    })
    expect(fs.rename).not.toHaveBeenCalled()
  })

  it('refuses an existing destination', async () => {
    jest.mocked(resolveDocEditPath)
      .mockResolvedValueOnce(inStore('Lore') as never)
      .mockResolvedValueOnce(inStore('Canon') as never)
    jest.mocked(moveFolder).mockRejectedValue(new FileOpError('Destination already exists: Canon', 'DEST_EXISTS'))

    const result = await executeDocEditTool('doc_move_folder', { mount_point: 'Shelf', path: 'Lore', new_path: 'Canon' }, context)

    expect(result.success).toBe(false)
    expect(result.error).toContain('Destination already exists: Canon')
  })

  // What that move does to the disk: lib/doc-edit/__tests__/project-store-agreement.test.ts.
  it('moves a project\'s legacy directory through the path resolver\'s folder move, not raw fs', async () => {
    jest.mocked(resolveDocEditPath)
      .mockResolvedValueOnce(legacy('Lore') as never)
      .mockResolvedValueOnce(legacy('Canon') as never)

    const result = await executeDocEditTool('doc_move_folder', { scope: 'project', path: 'Lore', new_path: 'Canon' }, context)

    expect(result.success).toBe(true)
    expect(moveResolvedFolder).toHaveBeenCalledWith(legacy('Lore'), legacy('Canon'))
    expect(fs.rename).not.toHaveBeenCalled()
    expect(moveFolder).not.toHaveBeenCalled()
  })

  it('leaves a legacy folder alone when its entry is outside the directory', async () => {
    jest.mocked(resolveDocEditPath)
      .mockResolvedValueOnce(legacy('annex/Lore') as never)
      .mockResolvedValueOnce(legacy('Canon') as never)
    jest.mocked(moveResolvedFolder).mockRejectedValueOnce(
      new PathResolutionError('annex/Lore is a symbolic link in a folder outside the store.', 'ACCESS_DENIED'),
    )

    const result = await executeDocEditTool('doc_move_folder', { scope: 'project', path: 'annex/Lore', new_path: 'Canon' }, context)

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('outside the store') })
    expect(fs.rename).not.toHaveBeenCalled()
  })
})
