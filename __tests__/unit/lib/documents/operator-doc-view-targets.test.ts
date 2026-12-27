/**
 * Document Mode shows a store file that is not text (an image, a PDF, a
 * .docx, any other binary) read-only. `viewTargetFor` (`lib/documents/core`) decides which
 * those are; opening one returns a view target and no text (its bytes are
 * never read as text), and an editor write to one is refused.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const TEXT = new Set(['.md', '.txt', '.json'])
jest.mock('@/lib/doc-edit', () => ({
  readFileWithMtime: jest.fn(),
  resolveDocEditPath: jest.fn(),
  writeFileWithMtimeCheck: jest.fn(),
  reindexSingleFile: jest.fn(),
  isTextFile: (p: string) => TEXT.has(p.slice(p.lastIndexOf('.')).toLowerCase()),
}))
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn() }))
jest.mock('@/lib/mount-index/database-store', () => ({
  DatabaseStoreError: class extends Error {},
  moveDatabaseDocument: jest.fn(),
  deleteDatabaseDocument: jest.fn(),
  readDatabaseDocument: jest.fn(),
  readDatabaseBlobForDocument: jest.fn(),
  databaseDocumentExists: jest.fn(async () => false),
  databaseFolderExists: jest.fn(async () => false),
}))
const mockFindLink = jest.fn()
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    docMountFileLinks: { findByMountPointAndPath: mockFindLink },
    docMountPoints: { findById: async (id: string) => ({ id, mountType: 'database', basePath: '' }) },
  }),
}))

import { readFileWithMtime, resolveDocEditPath, writeFileWithMtimeCheck } from '@/lib/doc-edit'
import { readDatabaseBlobForDocument } from '@/lib/mount-index/database-store'
import { viewTargetFor } from '@/lib/documents/core'
import {
  DocumentReadOnlyError,
  openDocumentFile,
  pickUntitledDocumentPath,
  writeDocumentFile,
  STANDALONE_ACCESS_CONTEXT,
} from '@/lib/documents/operator-doc-actions'

const T = '2026-10-31T00:00:00.000Z'

function resolved(relativePath: string, fields: Record<string, unknown> = {}) {
  return {
    absolutePath: '',
    scope: 'document_store',
    mountPointId: 'mp-1',
    mountPointName: 'Archive',
    mountType: 'database',
    basePath: '',
    relativePath,
    ...fields,
  }
}

const PDF_LINK = {
  relativePath: 'uploads/scan.pdf',
  fileName: 'scan.pdf',
  fileType: 'pdf',
  fileSizeBytes: 1213,
  originalMimeType: 'application/pdf',
  updatedAt: T,
}

beforeEach(() => {
  jest.clearAllMocks()
  mockFindLink.mockResolvedValue(PDF_LINK)
})

describe('viewTargetFor', () => {
  it('names a store file that is not text, from its index row', async () => {
    await expect(viewTargetFor(resolved('uploads/scan.pdf') as never)).resolves.toEqual({
      mountPointId: 'mp-1',
      ...PDF_LINK,
    })
  })

  it('leaves text files, files outside a store and missing database files to the editor', async () => {
    await expect(viewTargetFor(resolved('notes.md') as never)).resolves.toBeNull()
    await expect(viewTargetFor(resolved('scan.pdf', { mountPointId: undefined, scope: 'project' }) as never)).resolves.toBeNull()
    mockFindLink.mockResolvedValue(null)
    await expect(viewTargetFor(resolved('gone.pdf') as never)).resolves.toBeNull()
  })

  it('leaves every text file to the editor in either kind of store (#768)', async () => {
    mockFindLink.mockResolvedValue({ ...PDF_LINK, relativePath: 'notes.yaml', fileName: 'notes.yaml', fileType: 'txt' })
    TEXT.add('.yaml')
    try {
      await expect(viewTargetFor(resolved('notes.yaml') as never)).resolves.toBeNull()
      await expect(
        viewTargetFor(resolved('notes.yaml', { mountType: 'filesystem', absolutePath: '/x/notes.yaml' }) as never),
      ).resolves.toBeNull()
    } finally {
      TEXT.delete('.yaml')
    }
  })

  it('shows an SVG a database store kept as a blob read-only, and edits one it keeps as a document', async () => {
    TEXT.add('.svg')
    try {
      mockFindLink.mockResolvedValue({ ...PDF_LINK, relativePath: 'big.svg', fileName: 'big.svg', fileType: 'blob' })
      await expect(viewTargetFor(resolved('big.svg') as never)).resolves.toMatchObject({ fileName: 'big.svg', fileType: 'blob' })
      mockFindLink.mockResolvedValue({ ...PDF_LINK, relativePath: 'flow.svg', fileName: 'flow.svg', fileType: 'txt' })
      await expect(viewTargetFor(resolved('flow.svg') as never)).resolves.toBeNull()
    } finally {
      TEXT.delete('.svg')
    }
  })
})

describe('opening and writing a viewed file', () => {
  it('opens it with a view target and never reads its bytes as text', async () => {
    ;(resolveDocEditPath as jest.Mock).mockResolvedValue(resolved('uploads/scan.pdf'))
    const opened = await openDocumentFile(STANDALONE_ACCESS_CONTEXT, {
      scope: 'document_store',
      filePath: 'uploads/scan.pdf',
      mountPoint: 'Archive',
    })
    expect(opened).toMatchObject({ filePath: 'uploads/scan.pdf', content: '', isNew: false, viewer: { fileType: 'pdf' } })
    expect(readFileWithMtime).not.toHaveBeenCalled()
  })

  it('still opens a text file in the editor', async () => {
    ;(resolveDocEditPath as jest.Mock).mockResolvedValue(resolved('notes.md'))
    ;(readFileWithMtime as jest.Mock).mockResolvedValue({ content: '# Notes', mtime: 5, size: 7 })
    const opened = await openDocumentFile(STANDALONE_ACCESS_CONTEXT, {
      scope: 'document_store',
      filePath: 'notes.md',
      mountPoint: 'Archive',
    })
    expect(opened).toMatchObject({ content: '# Notes', mtime: 5 })
    expect(opened.viewer).toBeUndefined()
  })

  it('opens a text file uploaded as a blob from its own bytes', async () => {
    ;(resolveDocEditPath as jest.Mock).mockResolvedValue(resolved('uploads/notes.md'))
    ;(readFileWithMtime as jest.Mock).mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    ;(readDatabaseBlobForDocument as jest.Mock).mockResolvedValue({ content: '# Uploaded', mtime: 9, size: 10, source: 'blob-bytes' })
    const opened = await openDocumentFile(STANDALONE_ACCESS_CONTEXT, {
      scope: 'document_store',
      filePath: 'uploads/notes.md',
      mountPoint: 'Archive',
    })
    expect(opened).toMatchObject({ content: '# Uploaded', mtime: 9, isNew: false })
    expect(opened.viewer).toBeUndefined()
    expect(readDatabaseBlobForDocument).toHaveBeenCalledWith('mp-1', 'uploads/notes.md')
  })

  it('refuses an editor write to it', async () => {
    ;(resolveDocEditPath as jest.Mock).mockResolvedValue(resolved('uploads/scan.pdf'))
    await expect(
      writeDocumentFile(STANDALONE_ACCESS_CONTEXT, {
        scope: 'document_store',
        filePath: 'uploads/scan.pdf',
        mountPoint: 'Archive',
        content: '',
      }),
    ).rejects.toBeInstanceOf(DocumentReadOnlyError)
    expect(writeFileWithMtimeCheck).not.toHaveBeenCalled()
  })
})

describe('picking a name for a new document', () => {
  it('passes over a name an uploaded file holds', async () => {
    // To a document lookup an upload is not a document, so its name looked
    // free; the create then refused to write over it and New Document failed
    // with "A file already exists at that name" for as long as the upload sat
    // there.
    ;(resolveDocEditPath as jest.Mock).mockImplementation(async (_scope: string, filePath: string) => resolved(filePath))
    mockFindLink.mockImplementation(async (_mountPointId: string, relativePath: string) =>
      relativePath === 'Drafts/Untitled Document.md'
        ? { ...PDF_LINK, relativePath, fileName: 'Untitled Document.md', fileType: 'blob' }
        : null,
    )

    const picked = await pickUntitledDocumentPath(STANDALONE_ACCESS_CONTEXT, 'document_store', 'Archive', 'Drafts')

    expect(picked.filePath).toBe('Drafts/Untitled Document 2.md')
    expect(picked.resolved.relativePath).toBe('Drafts/Untitled Document 2.md')
  })
})
