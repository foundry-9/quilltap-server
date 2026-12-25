/**
 * The file-library importer, and the two rules that keep it honest.
 *
 *  1. **`storageKey` never transfers.** The exporting instance's key names a
 *     location in *its* storage (commonly `mount-blob:<mountPointId>:<blobId>`,
 *     a row in that instance's mount-index database). Copying it verbatim
 *     produces a row whose bytes live nowhere. The bytes are re-written
 *     through this instance's own bridge and the key it returns is recorded.
 *  2. **Post-bridge mime/size win.** The bridges transcode bitmaps to WebP, so
 *     the archive's `mimeType`/`size` describe bytes that no longer exist once
 *     written. Recording the archive's values re-introduces the "media_type X
 *     but bytes are Y" class of error.
 *
 * Since refactor 4.17 Phase 8 part 2 no `files` row is written: the link the
 * bridge writes, with its meta and subjects, is the record, so these tests
 * read what reaches the bridge (`written()`: its subjects as `linkedTo`, its
 * meta's tags as `tags`). A project-less file filed under a folder lands
 * under `imported/<folder>/`, where its link's path keeps the folder.
 *
 * Plus the `linkedTo` rule: an attachment pointing at something absent from
 * both the import and this instance is dropped, not kept. A dangling id is not
 * inert — `lib/cascade-delete.ts` reads `linkedTo` to decide whether a file is
 * still referenced, so a ghost reference keeps an orphan alive forever.
 */

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { uploadFile: jest.fn() },
}))

jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
}))

import { importFiles } from '@/lib/import/quilltap-import/import-files'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'
import type { IdMappingState, ImportOptions } from '@/lib/import/quilltap-import/types'

function emptyIdMaps(): IdMappingState {
  return {
    tags: new Map(),
    characters: new Map(),
    chats: new Map(),
    connectionProfiles: new Map(),
    imageProfiles: new Map(),
    embeddingProfiles: new Map(),
    roleplayTemplates: new Map(),
    projects: new Map(),
    groups: new Map(),
    mountPoints: new Map(),
    storedFiles: new Map(),
    messages: new Map(),
    writtenChats: new Set(),
    sceneCloses: new Map(),
    writtenRows: new Set(),
  } as unknown as IdMappingState
}

const OPTIONS: ImportOptions = {
  conflictStrategy: 'duplicate',
  includeMemories: false,
  includeRelatedEntities: true,
}

function makeFile(overrides: Record<string, unknown> = {}) {
  return {
    id: 'file-1',
    sha256: 'a'.repeat(64),
    originalFilename: 'plate.png',
    mimeType: 'image/png',
    size: 1234,
    linkedTo: [],
    tags: [],
    source: 'UPLOAD',
    category: 'IMAGE',
    projectId: null,
    folderPath: '/plates/',
    dataBase64: Buffer.from('some bytes').toString('base64'),
    _sourceStorageKey: 'mount-blob:mp-elsewhere:blob-elsewhere',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

/** What reached the Uploads bridge, read the way a row used to be. */
function written(call = 0): Record<string, unknown> {
  const arg = (writeUserUploadToMountStore as jest.Mock).mock.calls[call][0] as {
    subjects?: string[]
    meta?: { tags?: string[] }
  } & Record<string, unknown>
  return { ...arg, linkedTo: arg.subjects, tags: arg.meta?.tags }
}

describe('importFiles', () => {
  let filesCreate: jest.Mock
  let repos: Record<string, unknown>
  let warnings: string[]

  beforeEach(() => {
    jest.clearAllMocks()
    warnings = []

    filesCreate = jest.fn().mockImplementation(async (data: Record<string, unknown>) => ({
      ...data,
      id: 'file-new',
    }))
    repos = {
      files: { findById: jest.fn().mockResolvedValue(null), create: filesCreate, delete: jest.fn() },
      chats: { findById: jest.fn().mockResolvedValue(null), getMessages: jest.fn().mockResolvedValue([]) },
      characters: { findById: jest.fn().mockResolvedValue(null) },
      projects: { findById: jest.fn().mockResolvedValue(null) },
      // An older file record is looked up through its alias (none here).
      docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn().mockResolvedValue(null) },
      docMountFileLinks: { findByIdWithContent: jest.fn().mockResolvedValue(null) },
    }

    // The project-less path: this is what the uploads bridge hands back.
    ;(writeUserUploadToMountStore as jest.Mock).mockResolvedValue({
      storageKey: 'mount-blob:mp-here:blob-here',
      storedMimeType: 'image/webp',
      sizeBytes: 999,
    })
    ;(fileStorageManager.uploadFile as jest.Mock).mockResolvedValue({
      storageKey: 'mount-blob:mp-project:blob-project',
      storedMimeType: 'image/webp',
      sizeBytes: 888,
    })
  })

  it('writes the bytes again through this instance\'s bridge, never carrying the exporting instance\'s storage key', async () => {
    const counts = await importFiles(
      [makeFile()] as never,
      OPTIONS,
      repos as never,
      emptyIdMaps(),
      warnings
    )

    expect(counts.files).toBe(1)
    const arg = written()
    expect(arg.content).toEqual(Buffer.from('some bytes'))
    // Provenance fields and the archive's key reach nothing.
    expect(JSON.stringify({ ...arg, content: null })).not.toContain('mp-elsewhere')
    expect(arg).not.toHaveProperty('dataBase64')
    expect(arg).not.toHaveProperty('_bytesMissing')
  })

  it('records no row, so the archive\'s type and size are recorded nowhere: the link holds what the bridge stored', async () => {
    await importFiles([makeFile()] as never, OPTIONS, repos as never, emptyIdMaps(), warnings)

    expect(filesCreate).not.toHaveBeenCalled()
    // The archive's type is only the bridge's hint; it may transcode.
    expect(written().contentType).toBe('image/png')
  })

  it('routes a project-bound file through the project store bridge', async () => {
    const idMaps = emptyIdMaps()
    idMaps.projects.set('proj-old', 'proj-new')

    await importFiles(
      [makeFile({ projectId: 'proj-old' })] as never,
      OPTIONS,
      repos as never,
      idMaps,
      warnings
    )

    expect(fileStorageManager.uploadFile).toHaveBeenCalledTimes(1)
    expect(fileStorageManager.uploadFile).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-new', folderPath: '/plates/' }))
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
    // The link in the project's store keeps its folder: no row (refactor 4.17
    // Phase 8 part 2).
    expect(filesCreate).not.toHaveBeenCalled()
  })

  it('writes no row for a project-less file at the root (refactor 4.17 Phase 8 part 2)', async () => {
    const counts = await importFiles(
      [makeFile({ folderPath: '/' })] as never,
      OPTIONS,
      repos as never,
      emptyIdMaps(),
      warnings
    )

    expect(counts.files).toBe(1)
    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(1)
    expect(filesCreate).not.toHaveBeenCalled()
  })

  it('files a project-less file filed under a folder under imported/<folder>/, with no row (refactor 4.17 Phase 8 part 2)', async () => {
    // `makeFile` is filed under /plates/: the link's path keeps the folder,
    // where `filedFolderPaths` reads it back.
    await importFiles([makeFile()] as never, OPTIONS, repos as never, emptyIdMaps(), warnings)

    expect(filesCreate).not.toHaveBeenCalled()
    expect(written()).toEqual(expect.objectContaining({ subfolder: 'imported', folder: 'imported/plates' }))
  })

  it('skips a file whose bytes never made it into the archive', async () => {
    const counts = await importFiles(
      [makeFile({ dataBase64: undefined, _bytesMissing: true })] as never,
      OPTIONS,
      repos as never,
      emptyIdMaps(),
      warnings
    )

    expect(counts.files).toBe(0)
    expect(counts.skipped).toBe(1)
    expect(filesCreate).not.toHaveBeenCalled()
    expect(warnings.some((w) => w.includes('without its contents'))).toBe(true)
  })

  it('keeps a link the import remapped, keeps one that already exists here, drops the rest', async () => {
    const idMaps = emptyIdMaps()
    idMaps.characters.set('char-old', 'char-new')
    // A chat that was not part of the import but does exist on this instance.
    ;(repos.chats as { findById: jest.Mock }).findById.mockImplementation(async (id: string) =>
      id === 'chat-already-here' ? { id } : null
    )

    await importFiles(
      [makeFile({ linkedTo: ['char-old', 'chat-already-here', 'ghost-entity'] })] as never,
      OPTIONS,
      repos as never,
      idMaps,
      warnings
    )

    const created = written()
    expect(created.linkedTo).toEqual(['char-new', 'chat-already-here'])
    expect(warnings.some((w) => w.includes('were dropped'))).toBe(true)
  })

  it('passes the bridge the row\'s meta, with its remapped tags and kept links as subjects (refactor 4.17 Phase 7)', async () => {
    const idMaps = emptyIdMaps()
    idMaps.characters.set('char-old', 'char-new')
    idMaps.tags.set('tag-old', 'tag-new')

    await importFiles(
      [makeFile({
        linkedTo: ['char-old', 'ghost-entity'],
        tags: ['tag-old', 'tag-kept'],
        source: 'GENERATED',
        width: 640,
        height: 480,
        generationPrompt: 'a plate of oysters',
        generationModel: 'paint-1',
      })] as never,
      OPTIONS,
      repos as never,
      idMaps,
      warnings
    )

    expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({
        category: 'IMAGE',
        source: 'GENERATED',
        width: 640,
        height: 480,
        generationPrompt: 'a plate of oysters',
        generationModel: 'paint-1',
        tags: ['tag-new', 'tag-kept'],
      }),
      // The dropped ghost is no subject either.
      subjects: ['char-new'],
    }))
    expect(filesCreate).not.toHaveBeenCalled()
  })

  it('passes the project store upload the same meta for a project-bound file (refactor 4.17 Phase 7)', async () => {
    const idMaps = emptyIdMaps()
    idMaps.projects.set('proj-old', 'proj-new')

    await importFiles(
      [makeFile({ projectId: 'proj-old', category: 'DOCUMENT', source: 'UPLOADED' })] as never,
      OPTIONS,
      repos as never,
      idMaps,
      warnings
    )

    expect(fileStorageManager.uploadFile).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'proj-new',
      meta: expect.objectContaining({ category: 'DOCUMENT', source: 'UPLOADED', tags: [] }),
    }))
  })

  it('keeps a message id whose parent chat resolved', async () => {
    // chat-files-v2 writes [chatId, messageId]; dropping the finer link while
    // keeping the chat would quietly detach the attachment from its message.
    ;(repos.chats as { findById: jest.Mock; getMessages: jest.Mock }).findById.mockImplementation(
      async (id: string) => (id === 'chat-1' ? { id } : null)
    )
    ;(repos.chats as { getMessages: jest.Mock }).getMessages.mockResolvedValue([
      { id: 'msg-1', type: 'message' },
    ])

    await importFiles(
      [makeFile({ linkedTo: ['chat-1', 'msg-1'] })] as never,
      OPTIONS,
      repos as never,
      emptyIdMaps(),
      warnings
    )

    const created = written()
    expect(created.linkedTo).toEqual(['chat-1', 'msg-1'])
  })

  it('keeps a link to a message of a chat the import has still to replace, though the old copy lacks it (#1099)', async () => {
    const idMaps = emptyIdMaps()
    idMaps.chats.set('chat-1', 'chat-1')
    repos.chats = { findById: jest.fn(), getMessages: jest.fn().mockResolvedValue([{ id: 'msg-old' }]) }

    await importFiles(
      [makeFile({ linkedTo: ['chat-1', 'msg-new', 'msg-old'] })] as never,
      OPTIONS,
      repos as never,
      idMaps,
      warnings,
      [],
      new Map([['chat-1', new Set(['msg-new'])]])
    )

    expect(written().linkedTo).toEqual(['chat-1', 'msg-new'])
  })

  it('follows a message reminted with its duplicated chat (bug 228)', async () => {
    const idMaps = emptyIdMaps()
    idMaps.chats.set('chat-old', 'chat-copy')
    idMaps.messages.set('chat-old', new Map([['msg-old', 'msg-copy']]))

    await importFiles(
      [makeFile({ linkedTo: ['chat-old', 'msg-old'] })] as never,
      OPTIONS,
      repos as never,
      idMaps,
      warnings
    )

    const created = written()
    expect(created.linkedTo).toEqual(['chat-copy', 'msg-copy'])
  })

  it('drops a message id whose reminted chat is not named beside it, or that never landed', async () => {
    const idMaps = emptyIdMaps()
    idMaps.chats.set('chat-a', 'chat-a-copy')
    idMaps.chats.set('chat-b', 'chat-b-copy')
    // msg-x landed in chat B only; chat A's insert of it failed.
    idMaps.messages.set('chat-a', new Map())
    idMaps.messages.set('chat-b', new Map([['msg-x', 'msg-x-in-b']]))

    await importFiles(
      [makeFile({ linkedTo: ['chat-a', 'msg-x'] })] as never,
      OPTIONS,
      repos as never,
      idMaps,
      warnings
    )

    const created = written()
    expect(created.linkedTo).toEqual(['chat-a-copy'])
  })
})
