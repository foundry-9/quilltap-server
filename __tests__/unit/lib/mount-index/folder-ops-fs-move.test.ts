/**
 * Folder changes on a filesystem store keep the scanner's folder rows in
 * step with the disk. Moving a folder renames it on disk and carries its
 * index along: the link rows' paths, and the folder rows (in place, ids
 * kept). Deleting a folder removes its row with the directory. Before
 * either did, the old path lingered in the store's listing.
 */

import os from 'os'
import path from 'path'
import { promises as fs } from 'fs'

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

let base = ''
const mockRepos = {
  docMountPoints: { findById: jest.fn() },
  docMountFileLinks: { findByMountPointId: jest.fn(), findByMountPointAndPath: jest.fn(async () => null), update: jest.fn(), moveLink: jest.fn() },
  docMountFolders: { findByMountPointId: jest.fn(), findByMountPointAndPath: jest.fn(), update: jest.fn(), delete: jest.fn() },
}
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => mockRepos }))
jest.mock('@/lib/mount-index/file-ops', () => ({
  copyFile: jest.fn(),
  moveFile: jest.fn(),
  deleteFile: jest.fn(),
  resolveFsAbsolute: (_mp: unknown, rel: string) => path.join(base, rel),
}))
jest.mock('@/lib/mount-index/database-store', () => ({
  createDatabaseFolder: jest.fn(),
  deleteDatabaseFolder: jest.fn(),
  moveDatabaseFolder: jest.fn(),
}))
jest.mock('@/lib/mount-index/scanner', () => ({ createFilesystemFolder: jest.fn(), listFilesystemFolders: jest.fn() }))
jest.mock('@/lib/mount-index/db-store-events', () => ({ emitDocumentMoved: jest.fn() }))
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }))
const mockSweep = jest.fn(async () => 0)
const mockOpenBefore = jest.fn(async () => ({ ownPath: 'Notes', throughLinks: [] }))
jest.mock('@/lib/documents/core', () => ({
  openDocumentsBeforeMove: (...args: unknown[]) => mockOpenBefore(...(args as [])),
  sweepChatDocumentsAfterFolderMove: (...args: unknown[]) => mockSweep(...(args as [])),
}))
const mockEnsureFolderPath = jest.fn(async (_id: string, p: string) => `row:${p}`)
const mockFolderHasContents = jest.fn(async (_id: string, _folderId: string) => false)
jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: (id: string, p: string) => mockEnsureFolderPath(id, p),
  ensureFolderRows: (id: string, p: string) => mockEnsureFolderPath(id, p),
  folderHasContents: (id: string, folderId: string) => mockFolderHasContents(id, folderId),
}))

import { copyFolder, createFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops'
import { createFilesystemFolder, listFilesystemFolders } from '@/lib/mount-index/scanner'
import { BasePathUnavailableError } from '@/lib/mount-index/base-path-availability'

beforeEach(async () => {
  jest.clearAllMocks()
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-fs-move-'))
  await fs.mkdir(path.join(base, 'Notes/Deep'), { recursive: true })
  await fs.writeFile(path.join(base, 'Notes/Deep/readme.txt'), 'x')
  mockRepos.docMountPoints.findById.mockResolvedValue({ id: 'fs', mountType: 'filesystem', basePath: base, name: 'fs', enabled: true, conversionStatus: 'idle' })
  mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([{ id: 'l1', relativePath: 'Notes/Deep/readme.txt', folderId: 'f-deep' }])
  mockRepos.docMountFolders.findByMountPointId.mockResolvedValue([
    { id: 'f-notes', path: 'Notes' },
    { id: 'f-deep', path: 'Notes/Deep' },
  ])
})

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true })
})

describe('moveFolder on a filesystem store', () => {
  it('moves the directory, the link rows and the folder rows', async () => {
    await moveFolder({ mountPointId: 'fs', fromPath: 'Notes', toPath: 'Archive/Notes' })

    await expect(fs.access(path.join(base, 'Archive/Notes/Deep/readme.txt'))).resolves.toBeUndefined()
    expect(mockRepos.docMountFileLinks.moveLink).toHaveBeenCalledWith('l1', {
      mountPointId: 'fs',
      relativePath: 'Archive/Notes/Deep/readme.txt',
      fileName: 'readme.txt',
      folderId: 'f-deep',
    })
    expect(mockRepos.docMountFileLinks.update).not.toHaveBeenCalled()
    expect(mockEnsureFolderPath).toHaveBeenCalledWith('fs', 'Archive')
    expect(mockRepos.docMountFolders.update).toHaveBeenCalledWith('f-notes', {
      parentId: 'row:Archive',
      name: 'Notes',
      path: 'Archive/Notes',
    })
    expect(mockRepos.docMountFolders.update).toHaveBeenCalledWith('f-deep', { path: 'Archive/Notes/Deep' })
  })

  it('carries the rows when the source is typed in another casing (#147)', async () => {
    // #147 is a case-insensitive-disk bug (macOS, Windows). On a case-sensitive
    // disk (Linux, and CI) `notes` is a different folder from `Notes`, so there
    // the move must refuse it and leave every row alone.
    let caseInsensitive = true
    try { await fs.access(path.join(base, 'notes')) } catch { caseInsensitive = false }

    if (!caseInsensitive) {
      await expect(moveFolder({ mountPointId: 'fs', fromPath: 'notes', toPath: 'archive' }))
        .rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' })
      expect(mockRepos.docMountFileLinks.moveLink).not.toHaveBeenCalled()
      expect(mockRepos.docMountFolders.update).not.toHaveBeenCalled()
      return
    }

    await moveFolder({ mountPointId: 'fs', fromPath: 'notes', toPath: 'archive' })

    expect(mockRepos.docMountFileLinks.moveLink).toHaveBeenCalledWith('l1', {
      mountPointId: 'fs',
      relativePath: 'archive/Deep/readme.txt',
      fileName: 'readme.txt',
      folderId: 'f-deep',
    })
    expect(mockRepos.docMountFolders.update).toHaveBeenCalledWith('f-notes', { parentId: null, name: 'archive', path: 'archive' })
    expect(mockRepos.docMountFolders.update).toHaveBeenCalledWith('f-deep', { path: 'archive/Deep' })
  })

  it('sweeps the open documents under the folder (#147)', async () => {
    await moveFolder({ mountPointId: 'fs', fromPath: 'Notes', toPath: 'Archive' })

    expect(mockSweep).toHaveBeenCalledWith({
      scope: 'document_store',
      mountPoint: 'fs',
      mountPointId: 'fs',
      oldFolderPath: 'Notes',
      newFolderPath: 'Archive',
      before: { ownPath: 'Notes', throughLinks: [] },
    })
  })

  it('asks for the open documents of the chat the move was asked for in (#1141)', async () => {
    await moveFolder({ mountPointId: 'fs', fromPath: 'Notes', toPath: 'Archive', chatId: 'chat-1' })

    expect(mockOpenBefore).toHaveBeenCalledWith(
      { scope: 'document_store', mountPoint: 'fs', mountPointId: 'fs', folderPath: 'Notes' },
      { chatId: 'chat-1' },
    )
  })

  it('moves a nested folder to the top, leaving its old parent row alone', async () => {
    await moveFolder({ mountPointId: 'fs', fromPath: 'Notes/Deep', toPath: 'Deep' })

    expect(mockEnsureFolderPath).not.toHaveBeenCalled()
    expect(mockRepos.docMountFolders.update).toHaveBeenCalledTimes(1)
    expect(mockRepos.docMountFolders.update).toHaveBeenCalledWith('f-deep', { parentId: null, name: 'Deep', path: 'Deep' })
  })
})

describe('what stands in the way of a folder move on a filesystem store', () => {
  const move = (fromPath: string, toPath: string) => moveFolder({ mountPointId: 'fs', fromPath, toPath })
  const nothingIndexed = () => {
    expect(mockRepos.docMountFileLinks.moveLink).not.toHaveBeenCalled()
    expect(mockRepos.docMountFolders.update).not.toHaveBeenCalled()
  }

  it('is a broken link at the destination, which stays as it is (#1138)', async () => {
    await fs.symlink('gone', path.join(base, 'old'))
    await fs.symlink('Notes', path.join(base, 'linked'))

    for (const from of ['Notes', 'linked']) {
      await expect(move(from, 'old')).rejects.toMatchObject({ name: 'FileOpError', code: 'DEST_EXISTS' })
    }

    expect(await fs.readlink(path.join(base, 'old'))).toBe('gone')
    expect((await fs.readdir(base)).sort()).toEqual(['Notes', 'linked', 'old'])
    nothingIndexed()
  })

  it('is a broken link or a file at the destination of a copy', async () => {
    await fs.symlink('gone', path.join(base, 'old'))
    await fs.writeFile(path.join(base, 'plain'), 'x')
    jest.mocked(listFilesystemFolders).mockResolvedValue([])

    for (const toPath of ['old', 'plain']) {
      await expect(copyFolder({ mountPointId: 'fs', fromPath: 'Notes', toPath })).rejects.toMatchObject({ code: 'DEST_EXISTS' })
    }
    expect(createFilesystemFolder).not.toHaveBeenCalled()
  })

  it('is a file or a broken link higher up in the destination, for a move and a copy', async () => {
    await fs.symlink('gone', path.join(base, 'old'))
    await fs.writeFile(path.join(base, 'plain'), 'x')
    jest.mocked(listFilesystemFolders).mockResolvedValue([])

    for (const toPath of ['plain/x', 'plain/x/y', 'old/x']) {
      const refused = { name: 'FileOpError', code: 'INVALID_PATH', message: expect.not.stringContaining(base) }
      await expect(move('Notes', toPath)).rejects.toMatchObject(refused)
      await expect(copyFolder({ mountPointId: 'fs', fromPath: 'Notes', toPath })).rejects.toMatchObject(refused)
    }
    expect((await fs.readdir(base)).sort()).toEqual(['Notes', 'old', 'plain'])
    nothingIndexed()
  })

  it('is a source that is a file or a broken link', async () => {
    await fs.writeFile(path.join(base, 'plain'), 'x')
    await fs.symlink('gone', path.join(base, 'old'))

    for (const from of ['plain', 'old', 'nowhere']) {
      await expect(move(from, 'new')).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' })
    }
    nothingIndexed()
  })

  it('is the folder itself, by its own path or through a link to it; no folder is made', async () => {
    await fs.symlink('Notes', path.join(base, 'linked'))

    for (const to of ['Notes/New/Notes', 'linked/New/Notes']) {
      await expect(move('Notes', to)).rejects.toMatchObject({ code: 'INVALID_PATH' })
    }
    expect(await fs.readdir(path.join(base, 'Notes'))).toEqual(['Deep'])
    nothingIndexed()
  })

  it('is not the folder\'s own name in another letter case', async () => {
    await move('Notes', 'notes')
    expect(await fs.readdir(base)).toEqual(['notes'])
  })
})

describe('deleteFolder on a filesystem store', () => {
  it('removes the directory and its folder row', async () => {
    await fs.mkdir(path.join(base, 'Empty'))
    mockRepos.docMountFolders.findByMountPointAndPath.mockResolvedValue({ id: 'f-empty', path: 'Empty' })

    await deleteFolder({ mountPointId: 'fs', relativePath: 'Empty' })

    await expect(fs.access(path.join(base, 'Empty'))).rejects.toThrow()
    expect(mockRepos.docMountFolders.delete).toHaveBeenCalledWith('f-empty')
  })

  it('removes the row of a folder whose directory has already gone', async () => {
    // Deleted in Finder: the browser still lists the row, and deleting it
    // there used to answer "Folder not found" for good.
    mockRepos.docMountFolders.findByMountPointAndPath.mockResolvedValue({ id: 'f-ghost', path: 'Ghost' })

    await expect(deleteFolder({ mountPointId: 'fs', relativePath: 'Ghost' })).resolves.toMatchObject({
      mountPointId: 'fs',
      path: 'Ghost',
    })

    expect(mockRepos.docMountFolders.delete).toHaveBeenCalledWith('f-ghost')
  })

  it('keeps such a row while the index still files something under it', async () => {
    mockRepos.docMountFolders.findByMountPointAndPath.mockResolvedValue({ id: 'f-ghost', path: 'Ghost' })
    mockFolderHasContents.mockResolvedValueOnce(true)

    await expect(deleteFolder({ mountPointId: 'fs', relativePath: 'Ghost' })).rejects.toMatchObject({ code: 'CONFLICT' })

    expect(mockRepos.docMountFolders.delete).not.toHaveBeenCalled()
  })

  it('reports a file as no folder', async () => {
    await fs.writeFile(path.join(base, 'plain'), 'x')
    mockRepos.docMountFolders.findByMountPointAndPath.mockResolvedValue(null)
    await expect(deleteFolder({ mountPointId: 'fs', relativePath: 'plain' })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' })
  })

  it('still reports a folder with neither a directory nor a row as not found', async () => {
    mockRepos.docMountFolders.findByMountPointAndPath.mockResolvedValue(null)

    await expect(deleteFolder({ mountPointId: 'fs', relativePath: 'Nowhere' })).rejects.toMatchObject({
      code: 'SOURCE_NOT_FOUND',
    })
  })
})

describe('createFolder on a filesystem store', () => {
  it('makes the folder through the store\'s folder maker', async () => {
    await expect(createFolder({ mountPointId: 'fs', relativePath: '/Lore//Places/' })).resolves.toEqual({ mountPointId: 'fs', path: 'Lore/Places' })
    expect(createFilesystemFolder).toHaveBeenCalledWith(base, 'fs', 'Lore/Places')
  })

  it('answers a store whose folder is missing as a refusal', async () => {
    jest.mocked(createFilesystemFolder).mockRejectedValueOnce(
      new BasePathUnavailableError('/Volumes/Notes', { available: false, reason: 'missing', containerized: false, message: "The path '/Volumes/Notes' does not exist.", storeMessage: "The store's folder does not exist." }),
    )
    await expect(createFolder({ mountPointId: 'fs', relativePath: 'Lore' })).rejects.toMatchObject({ code: 'CONFLICT', message: "The store's folder does not exist." })
  })
})
