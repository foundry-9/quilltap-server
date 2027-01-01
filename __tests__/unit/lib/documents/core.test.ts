/**
 * The document core (`lib/documents/core`): every file-level job on a
 * document in a store, against both store kinds — a database-backed store and
 * a filesystem-backed one. The operator's Document Mode routes and the
 * `doc_*` tools both call these, so their behaviour is pinned here once.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/doc-edit', () => ({
  readFileWithMtime: jest.fn(),
  writeFileWithMtimeCheck: jest.fn(),
  statResolvedFile: jest.fn(),
  moveResolvedFile: jest.fn(),
  deleteResolvedFile: jest.fn(),
  reindexSingleFile: jest.fn(),
  isTextFile: (p: string) => /\.(md|txt|json|yaml)$/i.test(p),
}))
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn() }))
jest.mock('@/lib/mount-index/link-groups', () => ({ reindexLinkGroupSiblings: jest.fn() }))
jest.mock('@/lib/mount-index/file-ops', () => ({ updateLinkLocation: jest.fn(), deleteFile: jest.fn() }))
jest.mock('@/lib/mount-index/database-store', () => {
  class DatabaseStoreError extends Error {
    constructor(message: string, public code: string) {
      super(message)
    }
  }
  return {
    DatabaseStoreError,
    readDatabaseBlobForDocument: jest.fn(),
    databaseDocumentExists: jest.fn(),
    databaseFolderExists: jest.fn(),
    assertNameSuitsContent: jest.fn(),
    moveDatabaseFile: jest.fn(),
    deleteDatabaseDocument: jest.fn(),
  }
})
const mockRefreshStats = jest.fn()
const mockFindAllStores = jest.fn()
const mockFindByFilePath = jest.fn()
const mockFindUnderFolder = jest.fn()
const mockUpdateChatDocument = jest.fn()
const mockFindChat = jest.fn()
const mockFindProject = jest.fn()
const mockFindStoreById = jest.fn()
const mockFindLink = jest.fn()
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    docMountPoints: { refreshStats: mockRefreshStats, findAll: mockFindAllStores, findById: mockFindStoreById },
    docMountFileLinks: { findByMountPointAndPath: mockFindLink },
    chatDocuments: {
      findByFilePath: mockFindByFilePath,
      findPlaces: jest.fn(async () => mockFindByFilePath()),
      findUnderFolder: mockFindUnderFolder,
      findOpenForChat: async () => [],
      update: mockUpdateChatDocument,
      givePlace: async (id: string, _from: unknown, patch: unknown) => !!(await mockUpdateChatDocument(id, patch)),
    },
    chats: { findById: mockFindChat },
    projects: { findById: mockFindProject, findByIdRaw: mockFindProject },
  }),
}))

import {
  readFileWithMtime,
  writeFileWithMtimeCheck,
  statResolvedFile,
  moveResolvedFile,
  deleteResolvedFile,
  reindexSingleFile,
} from '@/lib/doc-edit'
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler'
import { reindexLinkGroupSiblings } from '@/lib/mount-index/link-groups'
import { deleteFile, updateLinkLocation } from '@/lib/mount-index/file-ops'
import {
  readDatabaseBlobForDocument,
  databaseDocumentExists,
  databaseFolderExists,
  moveDatabaseFile,
  deleteDatabaseDocument,
  DatabaseStoreError,
} from '@/lib/mount-index/database-store'
import {
  readDocument,
  statDocument,
  documentExists,
  pathTaken,
  writeDocument,
  createDocument,
  ensureDocument,
  afterDocumentWrite,
  renameDocument,
  deleteDocument,
  computeRenameTarget,
  sweepChatDocumentsAfterMove,
  sweepChatDocumentsAfterFolderMove,
  DocumentConflictError,
} from '@/lib/documents/core'

const flush = () => new Promise(resolve => setImmediate(resolve))

const enoent = () => Object.assign(new Error('ENOENT: not found'), { code: 'ENOENT' })

function db(relativePath: string) {
  return {
    absolutePath: '',
    scope: 'document_store',
    mountPointId: 'mp-db',
    mountPointName: 'Archive',
    mountType: 'database',
    basePath: '',
    relativePath,
  } as never
}

function disk(relativePath: string, fields: Record<string, unknown> = {}) {
  return {
    absolutePath: `/store/${relativePath}`,
    scope: 'document_store',
    mountPointId: 'mp-fs',
    mountPointName: 'Shelf',
    mountType: 'filesystem',
    basePath: '/store',
    relativePath,
    ...fields,
  } as never
}

const FILE = { isFile: true, size: 3, mtime: new Date(0) }
const DIR = { isFile: false, size: 0, mtime: new Date(0) }

beforeEach(() => {
  jest.clearAllMocks()
  // The project's official store row, as `resolveProjectStore` reads it.
  mockFindStoreById.mockImplementation(async (id: string) => ({ id, name: `Store ${id}`, enabled: true, ...(id === 'mp-fs' ? { basePath: '/srv/shelf' } : {}) }))
  jest.mocked(reindexSingleFile).mockResolvedValue(undefined as never)
  jest.mocked(reindexLinkGroupSiblings).mockResolvedValue(undefined as never)
  jest.mocked(databaseDocumentExists).mockResolvedValue(false)
  jest.mocked(databaseFolderExists).mockResolvedValue(false)
  jest.mocked(statResolvedFile).mockResolvedValue(null)
  // Nothing at any path, until a test says otherwise.
  jest.mocked(readFileWithMtime).mockRejectedValue(enoent())
  jest.mocked(readDatabaseBlobForDocument).mockResolvedValue(null)
  mockFindLink.mockResolvedValue(null)
})

/** The link row of an uploaded blob: it holds its path, and is no document. */
const BLOB_LINK = { id: 'link-blob', fileId: 'file-blob', fileType: 'blob', source: 'database' }

describe('readDocument', () => {
  it('reads the document at the path', async () => {
    jest.mocked(readFileWithMtime).mockResolvedValue({ content: 'hi', mtime: 1, size: 2 })

    await expect(readDocument(disk('a.md'))).resolves.toEqual({ content: 'hi', mtime: 1, size: 2, source: 'document' })
    expect(readDatabaseBlobForDocument).not.toHaveBeenCalled()
  })

  it('falls back to an uploaded blob in a database store (#134)', async () => {
    jest.mocked(readFileWithMtime).mockRejectedValue(enoent())
    jest.mocked(readDatabaseBlobForDocument).mockResolvedValue({ content: '# Up', mtime: 2, size: 4, source: 'blob-bytes' })

    await expect(readDocument(db('up.md'))).resolves.toEqual({ content: '# Up', mtime: 2, size: 4, source: 'blob-bytes' })
    expect(readDatabaseBlobForDocument).toHaveBeenCalledWith('mp-db', 'up.md')
  })

  it('carries a converted blob\'s MIME type', async () => {
    jest.mocked(readFileWithMtime).mockRejectedValue(enoent())
    jest.mocked(readDatabaseBlobForDocument).mockResolvedValue({
      content: 'text', mtime: 2, size: 900, source: 'blob-text', storedMimeType: 'application/pdf',
    })

    await expect(readDocument(db('scan.pdf'))).resolves.toMatchObject({ source: 'blob-text', storedMimeType: 'application/pdf' })
  })

  it('throws ENOENT when neither a document nor a blob is there', async () => {
    jest.mocked(readFileWithMtime).mockRejectedValue(enoent())
    jest.mocked(readDatabaseBlobForDocument).mockResolvedValue(null)

    await expect(readDocument(db('gone.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('never looks for a blob on disk', async () => {
    jest.mocked(readFileWithMtime).mockRejectedValue(enoent())

    await expect(readDocument(disk('gone.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(readDatabaseBlobForDocument).not.toHaveBeenCalled()
  })

  it('rethrows any failure other than absence', async () => {
    jest.mocked(readFileWithMtime).mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))

    await expect(readDocument(db('a.md'))).rejects.toMatchObject({ code: 'EACCES' })
    expect(readDatabaseBlobForDocument).not.toHaveBeenCalled()
  })
})

describe('statDocument / documentExists', () => {
  it('database: a document is a file, a folder row a folder', async () => {
    jest.mocked(databaseDocumentExists).mockResolvedValueOnce(true)
    await expect(statDocument(db('a.md'))).resolves.toBe('file')
    jest.mocked(databaseFolderExists).mockResolvedValueOnce(true)
    await expect(statDocument(db('Notes'))).resolves.toBe('folder')
    await expect(statDocument(db('gone.md'))).resolves.toBeNull()
  })

  it('disk: a regular file is a file, anything else a folder', async () => {
    jest.mocked(statResolvedFile).mockResolvedValueOnce(FILE)
    await expect(statDocument(disk('a.md'))).resolves.toBe('file')
    jest.mocked(statResolvedFile).mockResolvedValueOnce(DIR)
    await expect(statDocument(disk('Notes'))).resolves.toBe('folder')
    await expect(statDocument(disk('gone.md'))).resolves.toBeNull()
  })

  it('a path is taken by a database document, or by anything on disk', async () => {
    jest.mocked(databaseFolderExists).mockResolvedValueOnce(true)
    await expect(documentExists(db('Notes'))).resolves.toBe(false)
    jest.mocked(statResolvedFile).mockResolvedValueOnce(DIR)
    await expect(documentExists(disk('Notes'))).resolves.toBe(true)
  })

  it('an uploaded file exists in either kind of store, by its link row (#815)', async () => {
    // To statDocument an uploaded picture is not a document.
    await expect(statDocument(db('art/map.png'))).resolves.toBeNull()
    mockFindLink.mockResolvedValueOnce({ ...BLOB_LINK, relativePath: 'art/map.png' })
    await expect(documentExists(db('art/map.png'))).resolves.toBe(true)
    expect(mockFindLink).toHaveBeenLastCalledWith('mp-db', 'art/map.png')

    // Filed in a filesystem-backed store it has a link row and nothing on disk.
    mockFindLink.mockResolvedValueOnce({ ...BLOB_LINK, relativePath: 'art/map.png' })
    await expect(documentExists(disk('art/map.png'))).resolves.toBe(true)

    // A PDF and a Word document have types of their own (#1131).
    for (const fileType of ['pdf', 'docx']) {
      mockFindLink.mockResolvedValueOnce({ ...BLOB_LINK, fileType, relativePath: `scan.${fileType}` })
      await expect(documentExists(db(`scan.${fileType}`))).resolves.toBe(true)
    }

    // A picture a folder-backed store keeps on disk is gone with its file.
    mockFindLink.mockResolvedValueOnce({ ...BLOB_LINK, source: 'filesystem', relativePath: 'art/old.png' })
    await expect(documentExists(disk('art/old.png'))).resolves.toBe(false)

    // No link row, or a link that is no uploaded file: nothing is there.
    await expect(documentExists(db('art/gone.png'))).resolves.toBe(false)
    mockFindLink.mockResolvedValueOnce({ ...BLOB_LINK, source: 'filesystem', fileType: 'markdown', relativePath: 'stale.md' })
    await expect(documentExists(db('stale.md'))).resolves.toBe(false)
  })
})

describe('pathTaken', () => {
  it('database: a document, a folder and an uploaded blob each hold their path', async () => {
    await expect(pathTaken(db('free.md'))).resolves.toBe(false)

    jest.mocked(databaseDocumentExists).mockResolvedValueOnce(true)
    await expect(pathTaken(db('a.md'))).resolves.toBe(true)

    jest.mocked(databaseFolderExists).mockResolvedValueOnce(true)
    await expect(pathTaken(db('Notes'))).resolves.toBe(true)

    // To statDocument a blob is not a document; the link row says the path is held.
    await expect(statDocument(db('scan.pdf'))).resolves.toBeNull()
    mockFindLink.mockResolvedValueOnce({ ...BLOB_LINK, relativePath: 'scan.pdf' })
    await expect(pathTaken(db('scan.pdf'))).resolves.toBe(true)
    expect(mockFindLink).toHaveBeenLastCalledWith('mp-db', 'scan.pdf')
  })

  it('a filesystem store: anything on disk, or a link row the index holds for the path', async () => {
    await expect(pathTaken(disk('free.md'))).resolves.toBe(false)

    jest.mocked(statResolvedFile).mockResolvedValueOnce(DIR)
    await expect(pathTaken(disk('Notes'))).resolves.toBe(true)

    mockFindLink.mockResolvedValueOnce({ ...BLOB_LINK, relativePath: 'scan.pdf' })
    await expect(pathTaken(disk('scan.pdf'))).resolves.toBe(true)
  })

  it('outside any store: the disk alone answers', async () => {
    await expect(pathTaken(disk('free.md', { mountPointId: undefined }))).resolves.toBe(false)
    expect(mockFindLink).not.toHaveBeenCalled()

    jest.mocked(statResolvedFile).mockResolvedValueOnce(FILE)
    await expect(pathTaken(disk('a.md', { mountPointId: undefined }))).resolves.toBe(true)
  })
})

describe('writeDocument / afterDocumentWrite', () => {
  it('writes into a filesystem store and refreshes it, link siblings included', async () => {
    const resolved = disk('a.md')
    jest.mocked(writeFileWithMtimeCheck).mockResolvedValue({ mtime: 7 })

    await expect(writeDocument(resolved, 'body', 6)).resolves.toEqual({ mtime: 7 })
    await flush()

    expect(writeFileWithMtimeCheck).toHaveBeenCalledWith(resolved, 'body', 6)
    expect(reindexSingleFile).toHaveBeenCalledWith('mp-fs', 'a.md', '/store/a.md')
    expect(reindexLinkGroupSiblings).toHaveBeenCalledWith('mp-fs', 'a.md')
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith('mp-fs')
    expect(mockRefreshStats).toHaveBeenCalledWith('mp-fs')
  })

  it('writes into a database store, whose writer has re-chunked it, and only embeds and refreshes stats', async () => {
    const resolved = db('a.md')
    jest.mocked(writeFileWithMtimeCheck).mockResolvedValue({ mtime: 7 })

    await expect(writeDocument(resolved, 'body', 6)).resolves.toEqual({ mtime: 7 })
    await flush()

    expect(writeFileWithMtimeCheck).toHaveBeenCalledWith(resolved, 'body', 6)
    // The store's writer chunked the document and its link siblings before it returned.
    expect(reindexSingleFile).not.toHaveBeenCalled()
    expect(reindexLinkGroupSiblings).not.toHaveBeenCalled()
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledTimes(1)
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith('mp-db')
    expect(mockRefreshStats).toHaveBeenCalledTimes(1)
    expect(mockRefreshStats).toHaveBeenCalledWith('mp-db')
  })

  it('a refresh asked for on its own still leaves a database store\'s chunks to its writer', async () => {
    // The caller cannot ask for the re-chunk: for a database store it is the
    // writer's in the parent, and in the job child it would read the revision
    // a buffered write is about to replace.
    afterDocumentWrite(db('a.md'))
    await flush()
    expect(reindexSingleFile).not.toHaveBeenCalled()
    expect(reindexLinkGroupSiblings).not.toHaveBeenCalled()
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith('mp-db')
    expect(mockRefreshStats).toHaveBeenCalledWith('mp-db')
  })

  it('refreshes by mountPointId whatever the scope says (#133)', async () => {
    afterDocumentWrite(disk('a.md', { scope: 'project' }))
    await flush()
    expect(reindexSingleFile).toHaveBeenCalledWith('mp-fs', 'a.md', '/store/a.md')
  })

  it('leaves a path outside any store alone', async () => {
    afterDocumentWrite(disk('a.md', { scope: 'project', mountPointId: undefined }))
    await flush()
    expect(reindexSingleFile).not.toHaveBeenCalled()
  })

  it('swallows a refresh failure', async () => {
    jest.mocked(reindexSingleFile).mockRejectedValue(new Error('index locked'))
    afterDocumentWrite(disk('a.md'))
    await flush()
    expect(enqueueEmbeddingJobsForMountPoint).not.toHaveBeenCalled()
  })

  it.each([
    'mtime mismatch: expected 1, found 2',
    'File was modified by another process (mtime mismatch). Please reload and try again.',
  ])('turns a stale mtime into a DocumentConflictError (%s)', async message => {
    jest.mocked(writeFileWithMtimeCheck).mockRejectedValue(new Error(message))

    const error = await writeDocument(disk('a.md'), 'x', 1).catch(e => e)
    expect(error).toBeInstanceOf(DocumentConflictError)
    expect(error.message).toBe(message)
    expect(reindexSingleFile).not.toHaveBeenCalled()
  })

  it('rethrows any other write failure untouched', async () => {
    jest.mocked(writeFileWithMtimeCheck).mockRejectedValue(new Error('disk full'))
    await expect(writeDocument(disk('a.md'), 'x')).rejects.toThrow('disk full')
  })
})

describe('createDocument', () => {
  it.each([['database', db('new.md')], ['filesystem', disk('new.md')]])(
    'writes the content create-only in a %s store, or says the path is held',
    async (_kind, resolved) => {
      jest.mocked(writeFileWithMtimeCheck).mockResolvedValueOnce({ mtime: 9 })
      await expect(createDocument(resolved, 'Mine.')).resolves.toEqual({ created: true, mtime: 9 })
      expect(writeFileWithMtimeCheck).toHaveBeenCalledWith(resolved, 'Mine.', undefined, { createOnly: true })

      jest.mocked(writeFileWithMtimeCheck).mockRejectedValueOnce(Object.assign(new Error('held'), { code: 'PATH_TAKEN' }))
      await expect(createDocument(resolved, 'Mine.')).resolves.toEqual({ created: false })
    },
  )
})

describe('createDocument where only a link row is left (#1090)', () => {
  const row = (fileType: string) => ({ ...BLOB_LINK, fileType, relativePath: 'Plan.md' })

  it('writes in a filesystem store when the row is a document with no file on disk', async () => {
    mockFindLink.mockResolvedValue(row('markdown'))
    jest.mocked(writeFileWithMtimeCheck).mockResolvedValue({ mtime: 9 })
    await expect(createDocument(disk('Plan.md'), 'Mine.')).resolves.toEqual({ created: true, mtime: 9 })
    expect(writeFileWithMtimeCheck).toHaveBeenCalledWith(disk('Plan.md'), 'Mine.', undefined, { createOnly: true })
  })

  it.each([
    ['an upload in a filesystem store', disk('Plan.md'), 'blob'],
    ['a document in a database store', db('Plan.md'), 'markdown'],
  ])('writes nothing over %s', async (_what, resolved, fileType) => {
    mockFindLink.mockResolvedValue(row(fileType))
    await expect(createDocument(resolved, 'Mine.')).resolves.toEqual({ created: false })
    expect(writeFileWithMtimeCheck).not.toHaveBeenCalled()
  })
})

describe('ensureDocument', () => {
  it.each([['database', db('new.md')], ['filesystem', disk('new.md')]])(
    'creates a blank document in a %s store through the writer',
    async (_kind, resolved) => {
      jest.mocked(writeFileWithMtimeCheck).mockResolvedValue({ mtime: 9 })

      await expect(ensureDocument(resolved)).resolves.toEqual({ created: true, mtime: 9 })
      expect(writeFileWithMtimeCheck).toHaveBeenCalledWith(resolved, '', undefined, { createOnly: true })
    },
  )

  // The path was free when it was checked and held by the time the blank was
  // written: the blank must not replace what arrived. The writer refuses (an
  // exclusive create on disk, the write's own transaction in a database
  // store) and the caller is told nothing was created.
  it.each([['database', db('new.md')], ['filesystem', disk('new.md')]])(
    'keeps a file that took the path in a %s store after the check',
    async (_kind, resolved) => {
      jest.mocked(writeFileWithMtimeCheck).mockRejectedValue(
        Object.assign(new Error('Something is already at new.md; nothing was written.'), { code: 'PATH_TAKEN' }),
      )

      await expect(ensureDocument(resolved)).resolves.toEqual({ created: false })
      await flush()
      expect(reindexSingleFile).not.toHaveBeenCalled()
      expect(enqueueEmbeddingJobsForMountPoint).not.toHaveBeenCalled()
    },
  )

  it('still throws when the blank cannot be written for another reason', async () => {
    jest.mocked(writeFileWithMtimeCheck).mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))

    await expect(ensureDocument(disk('new.md'))).rejects.toThrow('denied')
  })

  it('leaves an existing document untouched', async () => {
    jest.mocked(databaseDocumentExists).mockResolvedValue(true)

    await expect(ensureDocument(db('a.md'))).resolves.toEqual({ created: false })
    expect(writeFileWithMtimeCheck).not.toHaveBeenCalled()
  })

  it('leaves an uploaded blob at the path untouched', async () => {
    mockFindLink.mockResolvedValue({ ...BLOB_LINK, relativePath: 'Untitled Document.md' })

    await expect(ensureDocument(db('Untitled Document.md'))).resolves.toEqual({ created: false })
    expect(writeFileWithMtimeCheck).not.toHaveBeenCalled()
  })
})

describe('renameDocument', () => {
  describe('database store', () => {
    it('moves the document', async () => {
      jest.mocked(databaseDocumentExists).mockImplementation(async (_mp, rel) => rel === 'a.md')

      await expect(renameDocument(db('a.md'), db('b.md'))).resolves.toEqual({ ok: true })
      expect(moveDatabaseFile).toHaveBeenCalledWith(
        { mountPointId: 'mp-db', relativePath: 'a.md' }, { mountPointId: 'mp-db', relativePath: 'b.md' },
      )
    })

    it('refuses a taken destination', async () => {
      jest.mocked(databaseDocumentExists).mockResolvedValue(true)

      await expect(renameDocument(db('a.md'), db('b.md'))).resolves.toEqual({ ok: false, reason: 'destination-taken' })
      expect(moveDatabaseFile).not.toHaveBeenCalled()
    })

    it('refuses a destination an uploaded blob holds, before the store is asked to move', async () => {
      jest.mocked(databaseDocumentExists).mockImplementation(async (_mp, rel) => rel === 'a.md')
      mockFindLink.mockImplementation(async (_mp: string, rel: string) =>
        rel === 'scan.md' ? { ...BLOB_LINK, relativePath: 'scan.md' } : null)

      await expect(renameDocument(db('a.md'), db('scan.md'))).resolves.toEqual({ ok: false, reason: 'destination-taken' })
      expect(moveDatabaseFile).not.toHaveBeenCalled()
    })

    it('allows a case-only rename', async () => {
      jest.mocked(databaseDocumentExists).mockResolvedValue(true)

      await expect(renameDocument(db('notes.md'), db('Notes.md'))).resolves.toEqual({ ok: true })
      expect(moveDatabaseFile).toHaveBeenCalledWith(
        { mountPointId: 'mp-db', relativePath: 'notes.md' }, { mountPointId: 'mp-db', relativePath: 'Notes.md' },
      )
    })

    it('reports a store CONFLICT as a taken destination', async () => {
      jest.mocked(databaseDocumentExists).mockImplementation(async (_mp, rel) => rel === 'a.md')
      jest.mocked(moveDatabaseFile).mockRejectedValue(new DatabaseStoreError('taken', 'CONFLICT'))

      await expect(renameDocument(db('a.md'), db('b.md'))).resolves.toEqual({ ok: false, reason: 'destination-taken' })
    })

    it('lets UNSUPPORTED bubble', async () => {
      jest.mocked(databaseDocumentExists).mockImplementation(async (_mp, rel) => rel === 'a.md')
      jest.mocked(moveDatabaseFile).mockRejectedValue(new DatabaseStoreError('no .pdf', 'UNSUPPORTED'))

      await expect(renameDocument(db('a.md'), db('b.pdf'))).rejects.toMatchObject({ code: 'UNSUPPORTED' })
    })

    it('reports a missing source and a folder source', async () => {
      await expect(renameDocument(db('gone.md'), db('b.md'))).resolves.toEqual({ ok: false, reason: 'source-missing' })
      jest.mocked(databaseFolderExists).mockResolvedValue(true)
      await expect(renameDocument(db('Notes'), db('Other'))).resolves.toEqual({ ok: false, reason: 'source-not-a-file' })
    })
  })

  describe('filesystem store', () => {
    it('moves the file and refreshes the new path', async () => {
      jest.mocked(statResolvedFile).mockImplementation(async r => ((r as { relativePath: string }).relativePath === 'a.md' ? FILE : null))

      await expect(renameDocument(disk('a.md'), disk('b.md'))).resolves.toEqual({ ok: true })
      await flush()

      expect(moveResolvedFile).toHaveBeenCalled()
      expect(reindexSingleFile).toHaveBeenCalledWith('mp-fs', 'b.md', '/store/b.md')
    })

    it('re-points the file\'s link instead of indexing the new path as a new file', async () => {
      jest.mocked(statResolvedFile).mockImplementation(async r => ((r as { relativePath: string }).relativePath === 'a.md' ? FILE : null))
      mockFindLink.mockImplementation(async (_mp: string, rel: string) =>
        rel === 'a.md' ? { id: 'link-a', fileId: 'file-a', fileType: 'markdown', relativePath: 'a.md' } : null)

      await expect(renameDocument(disk('a.md'), disk('notes/b.md'))).resolves.toEqual({ ok: true })
      await flush()

      expect(updateLinkLocation).toHaveBeenCalledWith({
        linkId: 'link-a', sourceMountPointId: 'mp-fs', sourceRelativePath: 'a.md', destMountPointId: 'mp-fs', destRelativePath: 'notes/b.md',
      })
      expect(jest.mocked(updateLinkLocation).mock.invocationCallOrder[0])
        .toBeGreaterThan(jest.mocked(moveResolvedFile).mock.invocationCallOrder[0])
      // The refresh then finds the link where the file now is.
      expect(reindexSingleFile).toHaveBeenCalledWith('mp-fs', 'notes/b.md', '/store/notes/b.md')
    })

    it('re-points nothing for a file the index does not hold, or outside any store', async () => {
      jest.mocked(statResolvedFile).mockImplementation(async r => ((r as { relativePath: string }).relativePath === 'a.md' ? FILE : null))

      await expect(renameDocument(disk('a.md'), disk('b.md'))).resolves.toEqual({ ok: true })
      await expect(renameDocument(disk('a.md', { mountPointId: null }), disk('b.md', { mountPointId: null })))
        .resolves.toEqual({ ok: true })

      expect(updateLinkLocation).not.toHaveBeenCalled()
    })

    it('refuses a taken destination', async () => {
      jest.mocked(statResolvedFile).mockResolvedValue(FILE)

      await expect(renameDocument(disk('a.md'), disk('b.md'))).resolves.toEqual({ ok: false, reason: 'destination-taken' })
      expect(moveResolvedFile).not.toHaveBeenCalled()
    })

    it('refuses a destination the store\'s index holds for a blob, though nothing is on disk there', async () => {
      jest.mocked(statResolvedFile).mockImplementation(async r => ((r as { relativePath: string }).relativePath === 'a.md' ? FILE : null))
      mockFindLink.mockImplementation(async (_mp: string, rel: string) =>
        rel === 'scan.pdf' ? { ...BLOB_LINK, relativePath: 'scan.pdf' } : null)

      await expect(renameDocument(disk('a.md'), disk('scan.pdf'))).resolves.toEqual({ ok: false, reason: 'destination-taken' })
      expect(moveResolvedFile).not.toHaveBeenCalled()
    })

    it('allows a case-only rename', async () => {
      jest.mocked(statResolvedFile).mockResolvedValue(FILE)

      await expect(renameDocument(disk('notes.md'), disk('Notes.md'))).resolves.toEqual({ ok: true })
    })
  })
})

describe('deleteDocument', () => {
  it('database: deletes, or tells a folder from nothing', async () => {
    jest.mocked(deleteDatabaseDocument).mockResolvedValueOnce(true)
    await expect(deleteDocument(db('a.md'))).resolves.toBe('deleted')

    jest.mocked(deleteDatabaseDocument).mockResolvedValue(false)
    await expect(deleteDocument(db('gone.md'))).resolves.toBe('not-found')
    jest.mocked(databaseFolderExists).mockResolvedValueOnce(true)
    await expect(deleteDocument(db('Notes'))).resolves.toBe('not-a-file')
  })

  // A store file goes through the store's own delete, which drops its index
  // row too: the folder watcher, when one is running, was the only thing that
  // did, and a store without one kept a row for a file that was gone.
  it('filesystem store: deletes through the store\'s own door, refuses a directory, reports nothing', async () => {
    jest.mocked(deleteFile).mockResolvedValueOnce({ deleted: true, mountPointId: 'mp-fs', path: 'a.md' })
    jest.mocked(statResolvedFile).mockResolvedValueOnce(FILE)
    await expect(deleteDocument(disk('a.md'))).resolves.toBe('deleted')
    expect(deleteFile).toHaveBeenCalledWith({ mountPointId: 'mp-fs', relativePath: 'a.md' })
    expect(deleteResolvedFile).not.toHaveBeenCalled()

    jest.mocked(statResolvedFile).mockResolvedValueOnce(DIR)
    await expect(deleteDocument(disk('Notes'))).resolves.toBe('not-a-file')
    // A store whose own folder is there, so that the file is what is missing.
    mockFindStoreById.mockResolvedValue({ id: 'mp-fs', enabled: true, conversionStatus: 'idle', mountType: 'filesystem', basePath: process.cwd() })
    await expect(deleteDocument(disk('gone.md'))).resolves.toBe('not-found')
    expect(deleteFile).toHaveBeenCalledTimes(1)
  })

  it('a path outside any store is unlinked', async () => {
    jest.mocked(statResolvedFile).mockResolvedValueOnce(FILE)
    await expect(deleteDocument(disk('a.md', { scope: 'general', mountPointId: undefined }))).resolves.toBe('deleted')
    expect(deleteResolvedFile).toHaveBeenCalledTimes(1)
    expect(deleteFile).not.toHaveBeenCalled()
  })
})

describe('computeRenameTarget', () => {
  it('keeps the directory and inherits the extension', () => {
    expect(computeRenameTarget('Notes/a.md', 'Better')).toEqual({
      ok: true,
      newFilePath: 'Notes/Better.md',
      newDisplayTitle: 'Better.md',
    })
  })

  it.each(['', 'a/b', 'a\\b', '..'])('rejects %j', title => {
    expect(computeRenameTarget('a.md', title).ok).toBe(false)
  })
})

describe('sweepChatDocumentsAfterMove', () => {
  // The same file in the project's official store ("Project Files: P",
  // mp-proj), recorded three ways by three chats, plus a namesake path in an
  // unrelated store and one in the filesystem `general` directory. A row
  // records its store by id; the rows by name are from before that.
  const STORES = [
    { id: 'mp-proj', name: 'Project Files: P', formerNames: ['Novel Notes'] },
    { id: 'mp-shelf', name: 'Shelf', formerNames: [] },
  ]
  const rows = [
    { id: 'r-name', chatId: 'chat-other', scope: 'document_store', mountPoint: 'Project Files: P', filePath: 'a.md' },
    { id: 'r-case', chatId: 'chat-third', scope: 'document_store', mountPoint: 'project files: p', filePath: 'a.md' },
    { id: 'r-project', chatId: 'chat-in-project', scope: 'project', mountPoint: null, filePath: 'a.md' },
    { id: 'r-elsewhere', chatId: 'chat-other', scope: 'document_store', mountPoint: 'Shelf', filePath: 'a.md' },
    { id: 'r-general', chatId: 'chat-other', scope: 'general', mountPoint: null, filePath: 'a.md' },
    { id: 'r-loose-project', chatId: 'chat-no-project', scope: 'project', mountPoint: null, filePath: 'a.md' },
  ]

  beforeEach(() => {
    mockFindByFilePath.mockResolvedValue(rows)
    mockUpdateChatDocument.mockImplementation(async (id: string) => ({ id }))
    mockFindAllStores.mockResolvedValue(STORES)
    mockFindChat.mockImplementation(async (id: string) =>
      id === 'chat-in-project' ? { id, projectId: 'proj-1' } : { id, projectId: null })
    mockFindProject.mockResolvedValue({ id: 'proj-1', officialMountPointId: 'mp-proj' })
  })

  const updatedIds = () => mockUpdateChatDocument.mock.calls.map(c => c[0]).sort()

  it('follows a move made as `project` into rows recorded by store name', async () => {
    await expect(sweepChatDocumentsAfterMove({
      scope: 'project',
      mountPoint: null,
      mountPointId: 'mp-proj',
      oldFilePath: 'a.md',
      newFilePath: 'Ledgers/a.md',
    })).resolves.toBe(3)

    expect(updatedIds()).toEqual(['r-case', 'r-name', 'r-project'])
    expect(mockUpdateChatDocument).toHaveBeenCalledWith('r-name', { filePath: 'Ledgers/a.md', displayTitle: 'a.md' })
  })

  it('re-addresses every swept row to the store a file moved into (#399)', async () => {
    await expect(sweepChatDocumentsAfterMove({
      scope: 'document_store',
      mountPoint: 'Project Files: P',
      mountPointId: 'mp-proj',
      oldFilePath: 'a.md',
      newFilePath: 'Ledgers/a.md',
      newMountPointId: 'mp-shelf',
    })).resolves.toBe(3)

    // The same rows a move inside the store would sweep — found by the store
    // the file left — each now naming the store and path it reached.
    expect(updatedIds()).toEqual(['r-case', 'r-name', 'r-project'])
    for (const id of ['r-case', 'r-name', 'r-project']) {
      expect(mockUpdateChatDocument).toHaveBeenCalledWith(id, {
        filePath: 'Ledgers/a.md',
        displayTitle: 'a.md',
        scope: 'document_store',
        mountPoint: 'mp-shelf',
      })
    }
  })

  it('follows a row that records the store by id, or by a name the store has since given up', async () => {
    mockFindByFilePath.mockResolvedValue([
      { id: 'r-id', chatId: 'chat-other', scope: 'document_store', mountPoint: 'mp-proj', filePath: 'a.md' },
      { id: 'r-former', chatId: 'chat-third', scope: 'document_store', mountPoint: 'novel notes', filePath: 'a.md' },
      { id: 'r-other-id', chatId: 'chat-other', scope: 'document_store', mountPoint: 'mp-shelf', filePath: 'a.md' },
    ])
    await sweepChatDocumentsAfterMove({
      scope: 'document_store', mountPoint: 'mp-proj', mountPointId: 'mp-proj', oldFilePath: 'a.md', newFilePath: 'b.md',
    })
    expect(updatedIds()).toEqual(['r-former', 'r-id'])
  })

  it('leaves a `project` row from a chat outside that project alone', async () => {
    mockFindByFilePath.mockResolvedValue([rows[2], rows[5]])
    await sweepChatDocumentsAfterMove({
      scope: 'project', mountPoint: null, mountPointId: 'mp-proj', oldFilePath: 'a.md', newFilePath: 'b.md',
    })
    expect(updatedIds()).toEqual(['r-project'])
  })

  it('follows a move made by store name into rows recorded as `project`', async () => {
    await sweepChatDocumentsAfterMove({
      scope: 'document_store',
      mountPoint: 'Project Files: P',
      mountPointId: 'mp-proj',
      oldFilePath: 'a.md',
      newFilePath: 'b.md',
      newDisplayTitle: 'B',
    })
    expect(updatedIds()).toEqual(['r-case', 'r-name', 'r-project'])
    expect(mockUpdateChatDocument).toHaveBeenCalledWith('r-project', { filePath: 'b.md', displayTitle: 'B' })
  })

  it('without a store id, matches only the exact address it was given', async () => {
    await sweepChatDocumentsAfterMove({
      scope: 'general', mountPoint: undefined, oldFilePath: 'a.md', newFilePath: 'b.md',
    })
    expect(updatedIds()).toEqual(['r-general'])
    expect(mockFindAllStores).not.toHaveBeenCalled()
  })

  it('treats a name two stores both used to carry as no match', async () => {
    mockFindAllStores.mockResolvedValue([
      { id: 'mp-proj', name: 'Novel', formerNames: ['Project Files: P'] },
      { id: 'mp-twin', name: 'Other', formerNames: ['project files: p'] },
    ])
    mockFindByFilePath.mockResolvedValue([rows[0]])
    await expect(sweepChatDocumentsAfterMove({
      scope: 'project', mountPoint: null, mountPointId: 'mp-proj', oldFilePath: 'a.md', newFilePath: 'b.md',
    })).resolves.toBe(0)
  })

  it('reads the stores and each chat once per sweep', async () => {
    mockFindByFilePath.mockResolvedValue([rows[0], { ...rows[0], id: 'r-name-2' }, rows[2], { ...rows[2], id: 'r-project-2' }])
    await sweepChatDocumentsAfterMove({
      scope: 'general', mountPoint: null, mountPointId: 'mp-proj', oldFilePath: 'a.md', newFilePath: 'b.md',
    })
    expect(mockFindAllStores).toHaveBeenCalledTimes(1)
    expect(mockFindChat).toHaveBeenCalledTimes(1)
    expect(updatedIds()).toEqual(['r-name', 'r-name-2', 'r-project', 'r-project-2'])
  })

  it('uses the repositories it is handed', async () => {
    const findByFilePath = jest.fn().mockResolvedValue([rows[4]])
    const givePlace = jest.fn().mockResolvedValue(true)
    await sweepChatDocumentsAfterMove(
      { scope: 'general', mountPoint: undefined, oldFilePath: 'a.md', newFilePath: 'b.md' },
      { repos: { chatDocuments: { findByFilePath, findPlaces: findByFilePath, givePlace } } as never },
    )
    expect(givePlace).toHaveBeenCalledWith('r-general', { filePath: 'a.md', scope: 'general', mountPoint: null }, { filePath: 'b.md', displayTitle: 'b.md' })
    expect(mockFindByFilePath).not.toHaveBeenCalled()
  })

  it('never throws', async () => {
    mockFindByFilePath.mockRejectedValue(new Error('locked'))
    await expect(sweepChatDocumentsAfterMove({
      scope: 'general', mountPoint: null, oldFilePath: 'a.md', newFilePath: 'b.md',
    })).resolves.toBe(0)
  })
})

describe('sweepChatDocumentsAfterFolderMove', () => {
  beforeEach(() => {
    mockUpdateChatDocument.mockImplementation(async (id: string) => ({ id }))
    mockFindAllStores.mockResolvedValue([
      { id: 'mp-proj', name: 'Project Files: P', formerNames: [] },
      { id: 'mp-shelf', name: 'Shelf', formerNames: [] },
    ])
    mockFindChat.mockResolvedValue({ id: 'chat-in-project', projectId: 'proj-1' })
    mockFindProject.mockResolvedValue({ id: 'proj-1', officialMountPointId: 'mp-proj' })
    mockFindUnderFolder.mockResolvedValue([
      { id: 'f-name', chatId: 'c1', scope: 'document_store', mountPoint: 'Project Files: P', filePath: 'Old/x.md' },
      { id: 'f-deep', chatId: 'chat-in-project', scope: 'project', mountPoint: null, filePath: 'Old/Sub/y.md' },
      { id: 'f-shelf', chatId: 'c1', scope: 'document_store', mountPoint: 'Shelf', filePath: 'Old/z.md' },
    ])
  })

  it('rewrites the prefix on every row in the same store, whatever address it was recorded under', async () => {
    await expect(sweepChatDocumentsAfterFolderMove({
      scope: 'project', mountPoint: null, mountPointId: 'mp-proj', oldFolderPath: 'Old', newFolderPath: 'New/Place',
    })).resolves.toBe(2)

    expect(mockFindUnderFolder).toHaveBeenCalledWith('Old')
    expect(mockUpdateChatDocument).toHaveBeenCalledWith('f-name', { filePath: 'New/Place/x.md', displayTitle: 'x.md' })
    expect(mockUpdateChatDocument).toHaveBeenCalledWith('f-deep', { filePath: 'New/Place/Sub/y.md', displayTitle: 'y.md' })
    expect(mockUpdateChatDocument).not.toHaveBeenCalledWith('f-shelf', expect.anything())
  })

  it('never throws', async () => {
    mockFindUnderFolder.mockRejectedValue(new Error('locked'))
    await expect(sweepChatDocumentsAfterFolderMove({
      scope: 'general', mountPoint: null, oldFolderPath: 'a', newFolderPath: 'b',
    })).resolves.toBe(0)
  })
})
