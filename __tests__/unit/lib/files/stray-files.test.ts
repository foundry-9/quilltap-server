/**
 * Stray files: bytes loose in the instance's files directory, in no store.
 * `lib/files/stray-files.ts` is the one place that says which rows are stray
 * and what filing or discarding them does (refactor 4.12 browser family,
 * phase 5: the replacement for the legacy browser's orphan clean-up).
 */

import { settleStrayFiles, surveyStrayFiles } from '@/lib/files/stray-files'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'
import { cleanupThumbnails } from '@/lib/files/thumbnail-utils'

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: {
    downloadFile: jest.fn(),
    deleteFile: jest.fn(),
  },
}))

jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
}))

jest.mock('@/lib/files/thumbnail-utils', () => ({
  canGenerateThumbnail: (mimeType: string) => mimeType.startsWith('image/'),
  cleanupThumbnails: jest.fn(),
}))

const mockDownload = fileStorageManager.downloadFile as jest.Mock
const mockDeleteBytes = fileStorageManager.deleteFile as jest.Mock
const mockWrite = writeUserUploadToMountStore as jest.Mock
const mockCleanupThumbnails = cleanupThumbnails as jest.Mock

type Row = Record<string, unknown> & { id: string }

function file(id: string, over: Record<string, unknown> = {}): Row {
  return {
    id,
    userId: 'user-1',
    originalFilename: `${id}.txt`,
    mimeType: 'text/plain',
    size: 100,
    sha256: `sha-${id}`,
    storageKey: `loose/${id}.txt`,
    projectId: null,
    folderPath: '/',
    linkedTo: [],
    fileStatus: 'ok',
    ...over,
  }
}

function makeRepos(files: Row[], characters: Array<Record<string, unknown>> = []) {
  return {
    files: {
      findAll: jest.fn(async () => files),
      update: jest.fn(async (id: string, data: Record<string, unknown>) => ({ id, ...data })),
      delete: jest.fn(async () => true),
    },
    characters: {
      // Raw rows: a character whose vault is unreadable still protects its avatar.
      findAllRaw: jest.fn(async () => characters),
    },
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockDownload.mockResolvedValue(Buffer.from('bytes'))
  mockDeleteBytes.mockResolvedValue(undefined)
  mockWrite.mockResolvedValue({
    storageKey: 'mount-blob:mp-uploads:blob-1',
    relativePath: 'recovered/unique.txt',
    storedMimeType: 'text/plain',
    sizeBytes: 5,
    sha256: 'sha-as-stored',
  })
})

describe('surveyStrayFiles', () => {
  it('counts only loose files nothing points at, split into copies and unique', async () => {
    const repos = makeRepos([
      file('tracked', { storageKey: 'mount-blob:mp:b0', sha256: 'sha-shared' }),
      file('copy', { fileStatus: 'orphaned', sha256: 'sha-shared', size: 10 }),
      file('unique', { fileStatus: 'orphaned', size: 30 }),
      file('avatar', { fileStatus: 'orphaned', size: 50 }),
      file('ordinary'),
    ], [{ defaultImageId: 'avatar', avatarOverrides: [] }])

    const survey = await surveyStrayFiles(repos as never)

    expect(survey).toEqual({
      strayCount: 2,
      referencedCount: 1,
      duplicateCount: 1,
      uniqueCount: 1,
      totalSize: 40,
      uniqueSize: 30,
    })
    expect(repos.files.update).not.toHaveBeenCalled()
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it('treats a file with linkedTo entries, and the same bytes under another id, as referenced', async () => {
    const repos = makeRepos([
      file('linked', { fileStatus: 'orphaned', linkedTo: ['message-1'], sha256: 'sha-linked' }),
      file('same-bytes', { fileStatus: 'orphaned', sha256: 'sha-linked' }),
    ])

    const survey = await surveyStrayFiles(repos as never)

    expect(survey.referencedCount).toBe(2)
    expect(survey.strayCount).toBe(0)
  })

  it('counts a file the old clean-up set aside in /orphans/ while its bytes are still loose', async () => {
    const repos = makeRepos([
      file('set-aside', { folderPath: '/orphans/' }),
      file('in-store', { folderPath: '/orphans/', storageKey: 'mount-blob:mp:b1' }),
      file('project-file', { folderPath: '/orphans/', projectId: 'project-1' }),
    ])

    const survey = await surveyStrayFiles(repos as never)

    expect(survey.strayCount).toBe(1)
    expect(survey.uniqueCount).toBe(1)
  })

  it('never counts a store-resident row, whatever its status', async () => {
    const repos = makeRepos([file('in-store', { fileStatus: 'orphaned', storageKey: 'mount-blob:mp:b2' })])

    expect((await surveyStrayFiles(repos as never)).strayCount).toBe(0)
  })
})

describe('settleStrayFiles', () => {
  it('files a unique stray under recovered/, repoints its row, then removes the loose bytes', async () => {
    const unique = file('unique', { fileStatus: 'orphaned', projectId: 'project-1', description: 'a note' })
    const repos = makeRepos([unique])
    const order: string[] = []
    repos.files.update.mockImplementation(async (id: string, data: Record<string, unknown>) => {
      order.push('repoint')
      return { id, ...data }
    })
    mockDeleteBytes.mockImplementation(async () => { order.push('remove-bytes') })

    const outcome = await settleStrayFiles(repos as never, 'file')

    expect(mockWrite).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'unique.txt',
      subfolder: 'recovered',
      contentType: 'text/plain',
      description: 'a note',
    }))
    expect(repos.files.update).toHaveBeenCalledWith('unique', {
      storageKey: 'mount-blob:mp-uploads:blob-1',
      mimeType: 'text/plain',
      size: 5,
      // The hash of the bytes as stored, not of the loose file: a picture is
      // transcoded on the way in.
      sha256: 'sha-as-stored',
      projectId: null,
      folderPath: null,
      fileStatus: 'ok',
    })
    // The row leaves the loose path before the bytes go, so the watcher's
    // unlink event finds no row to delete.
    expect(order).toEqual(['repoint', 'remove-bytes'])
    expect(mockDeleteBytes).toHaveBeenCalledWith(unique)
    expect(repos.files.delete).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ mode: 'file', filed: 1, discarded: 0, errors: [] })
  })

  it('gives the new link the row\'s own meta (refactor 4.17 Phase 7)', async () => {
    const TAG = '7d2e4f60-1a3b-4c5d-8e9f-0a1b2c3d4e5f'
    const picture = file('picture', {
      fileStatus: 'orphaned',
      originalFilename: 'picture.png',
      mimeType: 'image/png',
      category: 'IMAGE',
      source: 'GENERATED',
      width: 320,
      height: 200,
      generationPrompt: 'a lamp-lit study',
      generationModel: 'paint-1',
      tags: [TAG],
    })
    const repos = makeRepos([picture])

    await settleStrayFiles(repos as never, 'file')

    expect(mockWrite).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'picture.png',
      subfolder: 'recovered',
      meta: expect.objectContaining({
        category: 'IMAGE',
        source: 'GENERATED',
        width: 320,
        height: 200,
        generationPrompt: 'a lamp-lit study',
        generationModel: 'paint-1',
        tags: [TAG],
      }),
      // A stray is linked to nothing, so its link has no subjects.
      subjects: [],
    }))
  })

  it('removes copies under either mode, and unique strays only under discard', async () => {
    const rows = [
      file('tracked', { storageKey: 'mount-blob:mp:b0', sha256: 'sha-shared' }),
      file('copy', { fileStatus: 'orphaned', sha256: 'sha-shared', mimeType: 'image/png' }),
      file('unique', { fileStatus: 'orphaned' }),
    ]

    const filing = makeRepos(rows)
    const filed = await settleStrayFiles(filing as never, 'file')
    expect(filing.files.delete).toHaveBeenCalledTimes(1)
    expect(filing.files.delete).toHaveBeenCalledWith('copy')
    expect(mockCleanupThumbnails).toHaveBeenCalledTimes(1)
    expect(filed).toMatchObject({ filed: 1, discarded: 1 })

    jest.clearAllMocks()
    const discarding = makeRepos(rows)
    const discarded = await settleStrayFiles(discarding as never, 'discard')
    expect(discarding.files.delete).toHaveBeenCalledWith('copy')
    expect(discarding.files.delete).toHaveBeenCalledWith('unique')
    expect(mockWrite).not.toHaveBeenCalled()
    expect(discarded).toMatchObject({ filed: 0, discarded: 2 })
  })

  it('keeps a referenced stray under discard and sets its status right', async () => {
    const repos = makeRepos(
      [file('avatar', { fileStatus: 'orphaned' })],
      [{ defaultImageId: null, avatarOverrides: [{ imageId: 'avatar' }] }],
    )

    const outcome = await settleStrayFiles(repos as never, 'discard')

    expect(repos.files.update).toHaveBeenCalledWith('avatar', { fileStatus: 'ok' })
    expect(repos.files.delete).not.toHaveBeenCalled()
    expect(mockDeleteBytes).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ kept: 1, discarded: 0 })
  })

  it('records one file\'s failure and carries on with the rest', async () => {
    const repos = makeRepos([
      file('first', { fileStatus: 'orphaned' }),
      file('second', { fileStatus: 'orphaned' }),
    ])
    mockDownload.mockRejectedValueOnce(new Error('unreadable'))

    const outcome = await settleStrayFiles(repos as never, 'file')

    expect(outcome.filed).toBe(1)
    expect(outcome.errors).toEqual(['first.txt: unreadable'])
    // The failed file keeps its row and its bytes.
    expect(repos.files.update).toHaveBeenCalledTimes(1)
    expect(repos.files.update).toHaveBeenCalledWith('second', expect.any(Object))
  })
})
