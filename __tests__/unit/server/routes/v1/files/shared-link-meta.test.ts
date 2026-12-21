/**
 * The Files API's one writer (`saveFileEntry` in server/routes/v1/files/shared.ts)
 * writes the new link's meta and subjects beside it (refactor 4.17 Phase 7)
 * and no `files` row (Phase 8 part 2).
 *
 * A new file's meta is source UPLOADED, the caller's category, linkedTo as
 * subjects, tags; an overwrite replaces the earlier file, and the new link
 * takes that file's own meta and subjects, as the row it repointed did.
 * Both bridges are the global mocks from jest.setup.ts; the overwrite lookup
 * is mocked here. Subject imports first, bare jest.mock factories after.
 */

import { saveFileEntry } from '@/server/routes/v1/files/shared'
import { findAndPrepareOverwrite } from '@/lib/files/overwrite-utils'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/files/overwrite-utils', () => ({
  findAndPrepareOverwrite: jest.fn(),
}))

const CHARACTER_ID = '3c1d6a52-8f0e-4b8a-9d4e-2a7b5c9e1f30'
const TAG_ID = '7d2e4f60-1a3b-4c5d-8e9f-0a1b2c3d4e5f'

const filesCreate = jest.fn()
const filesUpdate = jest.fn()

function options(overrides: Record<string, unknown> = {}) {
  return {
    ctx: { user: { id: 'user-1' }, repos: { files: { create: filesCreate, update: filesUpdate } } } as any,
    filename: 'notes.md',
    contentBuffer: Buffer.from('# Notes'),
    mimeType: 'text/markdown',
    projectId: null,
    folderPath: '/',
    category: 'DOCUMENT' as const,
    linkedTo: [CHARACTER_ID],
    tags: [TAG_ID],
    overwriteLogMessage: 'overwrote',
    createLogMessage: 'created',
    ...overrides,
  }
}

const stored = {
  storageKey: 'mount-blob:store:blob-1',
  mountPointId: 'store',
  blobId: 'blob-1',
  linkId: 'link-1',
  relativePath: 'uploads/notes.md',
  storedMimeType: 'text/markdown',
  sizeBytes: 7,
  sha256: 'a'.repeat(64),
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(findAndPrepareOverwrite).mockResolvedValue(null)
  filesCreate.mockImplementation(async (data: Record<string, unknown>, opts: { id: string }) => ({ ...data, id: opts.id }))
  filesUpdate.mockImplementation(async (id: string, patch: Record<string, unknown>) => ({ id, ...patch }))
  jest.mocked(writeUserUploadToMountStore).mockResolvedValue(stored as never)
  jest.mocked(fileStorageManager.uploadFile).mockResolvedValue(stored as never)
})

describe('saveFileEntry — link meta beside the link (refactor 4.17 Phase 7)', () => {
  it('a new project-less upload passes the Uploads bridge its row\'s meta and linkedTo as subjects', async () => {
    await saveFileEntry(options())

    expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ category: 'DOCUMENT', source: 'UPLOADED', tags: [TAG_ID] }),
      subjects: [CHARACTER_ID],
    }))
    expect(filesCreate).not.toHaveBeenCalled()
  })

  it('answers with the link: its id as both id and fileId, 201 for a new file', async () => {
    const { fileEntry, statusCode } = await saveFileEntry(options())

    expect(statusCode).toBe(201)
    expect(fileEntry).toMatchObject({
      id: 'link-1',
      fileId: 'link-1',
      filepath: '/api/v1/files/link-1',
      originalFilename: 'notes.md',
      mimeType: 'text/markdown',
      size: 7,
      category: 'DOCUMENT',
      projectId: null,
      folderPath: '/',
      fileStatus: 'ok',
    })
  })

  it('a project-less upload with a folder is filed under that folder in Quilltap Uploads, and the replace check looks there', async () => {
    await saveFileEntry(options({ folderPath: '/Letters/' }))

    expect(findAndPrepareOverwrite).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ projectId: null, folderPath: '/Letters/', filename: 'notes.md' }))
    expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({ subfolder: 'uploads', folder: '/Letters/' }))
  })

  it('a new project upload passes the project store upload the same meta', async () => {
    await saveFileEntry(options({ projectId: 'project-1', category: 'IMAGE', mimeType: 'image/webp' }))

    expect(filesCreate).not.toHaveBeenCalled()
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
    expect(fileStorageManager.uploadFile).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-1',
      meta: expect.objectContaining({ category: 'IMAGE', source: 'UPLOADED', tags: [TAG_ID] }),
      subjects: [CHARACTER_ID],
    }))
  })

  it('an overwrite gives the new link the replaced file\'s own meta and subjects, and answers 200', async () => {
    jest.mocked(findAndPrepareOverwrite).mockResolvedValue({
      replaced: {
        linkId: 'old-link',
        link: { id: 'old-link' },
        meta: {
          linkId: 'old-link',
          category: 'IMAGE',
          source: 'GENERATED',
          width: 512,
          height: 768,
          generationPrompt: 'a lighthouse at dusk',
          generationModel: 'paint-1',
          generationRevisedPrompt: null,
          generationKey: null,
          generationModeration: null,
          tags: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
      replacedSubjects: ['5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b'],
    } as never)

    const { fileEntry, statusCode } = await saveFileEntry(options())

    expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({
        category: 'IMAGE',
        source: 'GENERATED',
        width: 512,
        height: 768,
        generationPrompt: 'a lighthouse at dusk',
        generationModel: 'paint-1',
        tags: [],
      }),
      subjects: ['5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b'],
    }))
    const input = jest.mocked(writeUserUploadToMountStore).mock.calls[0][0] as { meta: Record<string, unknown> }
    expect(input.meta).not.toHaveProperty('linkId')
    expect(statusCode).toBe(200)
    expect(fileEntry.id).toBe('link-1')
    expect(filesCreate).not.toHaveBeenCalled()
    expect(filesUpdate).not.toHaveBeenCalled()
  })
})
