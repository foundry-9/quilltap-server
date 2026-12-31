/**
 * The file library's import of a 4.18 bundle's `library_file` records, and of
 * an older bundle's `file` records, through one path (refactor 4.17 file
 * identity spec §5.9, Phase 10).
 *
 * A `library_file` is a stored file: a link id, its meta, its subjects and its
 * caption. It lands in the mapped project's store or Quilltap Uploads
 * `imported/` with all of them beside the new link, and its link id maps to
 * that link in `idMaps.storedFiles`, as an older `file` record's `files.id`
 * does. Conflicts are by what the bundle's id names here: the link itself for
 * a `library_file`, and for a `file` record the live link its alias names.
 */

jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn())
jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn())
jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn().mockReturnValue({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  },
}))

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/file-storage/manager', () => ({ fileStorageManager: { uploadFile: jest.fn() } }))
jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
  getUserUploadsStore: jest.fn(async () => ({ mountPointId: 'mp-uploads', mountPointName: 'Quilltap Uploads' })),
}))
jest.mock('@/lib/file-storage/project-store-bridge', () => ({
  getProjectDocumentStore: jest.fn(async (projectId: string | null) =>
    projectId ? { mountPointId: `mp-project-${projectId}`, mountPointName: 'Project store' } : null),
}))

import { createHash } from 'crypto'
import { importFiles } from '@/lib/import/quilltap-import/import-files'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'
import type { IdMappingState, ImportOptions } from '@/lib/import/quilltap-import/types'
import type { ExportedLibraryFileWithBytes } from '@/lib/export/types'

const CHAT_OLD = 'chat-old'
const CHAT_NEW = 'chat-new'
const NOW = '2026-12-12T10:00:00.000Z'

function emptyIdMaps(): IdMappingState {
  return {
    tags: new Map(), characters: new Map(), chats: new Map(), connectionProfiles: new Map(), imageProfiles: new Map(),
    embeddingProfiles: new Map(), roleplayTemplates: new Map(), projects: new Map(), groups: new Map(),
    mountPoints: new Map(), storedFiles: new Map(), messages: new Map(), writtenChats: new Set(), writtenRows: new Set(),
  } as unknown as IdMappingState
}

const options = (conflictStrategy: ImportOptions['conflictStrategy']): ImportOptions => ({
  conflictStrategy, includeMemories: false, includeRelatedEntities: true,
})

const BYTES = Buffer.from('a plate of oysters')

function libraryFile(overrides: Partial<ExportedLibraryFileWithBytes> = {}): ExportedLibraryFileWithBytes {
  return {
    id: 'link-old',
    fileName: 'plate.webp',
    originalFileName: 'plate.png',
    mimeType: 'image/webp',
    originalMimeType: 'image/png',
    fileType: 'blob',
    sha256: createHash('sha256').update(BYTES).digest('hex'),
    size: BYTES.length,
    description: 'A plate of oysters',
    folder: 'chat',
    storeKind: 'uploads',
    projectId: null,
    meta: {
      category: 'IMAGE', source: 'GENERATED', width: 640, height: 480, generationPrompt: 'oysters on ice',
      generationModel: 'paint-1', generationRevisedPrompt: null, generationKey: null, generationModeration: 'moderated',
      tags: ['tag-old'], createdAt: NOW, updatedAt: NOW,
    },
    subjects: [CHAT_OLD, 'ghost-entity'],
    createdAt: NOW,
    updatedAt: NOW,
    dataBase64: BYTES.toString('base64'),
    ...overrides,
  }
}

function legacyFile() {
  return {
    id: 'file-old',
    sha256: 'a'.repeat(64),
    originalFilename: 'chart.png',
    mimeType: 'image/png',
    size: 4,
    linkedTo: [CHAT_OLD],
    tags: [],
    source: 'UPLOADED',
    category: 'IMAGE',
    projectId: null,
    folderPath: '/charts/',
    description: 'The harbour chart',
    dataBase64: Buffer.from([1, 2, 3, 4]).toString('base64'),
    createdAt: NOW,
    updatedAt: NOW,
  }
}

describe('importFiles — library_file records', () => {
  let repos: Record<string, any>
  let warnings: string[]
  let links: number

  beforeEach(() => {
    jest.clearAllMocks()
    warnings = []
    links = 0
    repos = {
      // No `files` repository: the import neither reads nor writes a row (refactor 4.17 Phase 11).
      chats: { findById: jest.fn().mockResolvedValue(null), getMessages: jest.fn().mockResolvedValue([]) },
      characters: { findByIdRaw: jest.fn().mockResolvedValue(null) },
      projects: { findByIdRaw: jest.fn().mockResolvedValue(null) },
      docMountFileLinks: {
        findByIdWithContent: jest.fn().mockResolvedValue(null),
        // No stored file holds the bundle's bytes unless a test says so (#659).
        findBySha256: jest.fn().mockResolvedValue([]),
      },
      docMountLinkMeta: { upsertLinkMeta: jest.fn(), addSubjects: jest.fn(), findByLinkIds: jest.fn().mockResolvedValue(new Map()) },
      docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn().mockResolvedValue(null) },
      docMountBlobs: {
        findByFileId: jest.fn().mockResolvedValue({ id: 'blob-here' }),
        updateDescription: jest.fn().mockResolvedValue({ id: 'blob-here' }),
      },
    }
    ;(writeUserUploadToMountStore as jest.Mock).mockImplementation(async () => ({
      storageKey: 'mount-blob:mp-uploads:blob-here',
      storedMimeType: 'image/webp',
      sizeBytes: BYTES.length,
      sha256: 'b'.repeat(64),
      linkId: `link-new-${++links}`,
    }))
    ;(fileStorageManager.uploadFile as jest.Mock).mockResolvedValue({
      storageKey: 'mount-blob:mp-project:blob-project',
      storedMimeType: 'text/markdown',
      sizeBytes: 9,
      sha256: 'c'.repeat(64),
      linkId: 'link-in-project',
    })
  })

  it('lands in Uploads imported/ with its meta, subjects and caption beside the new link, and maps its link id', async () => {
    const idMaps = emptyIdMaps()
    idMaps.chats.set(CHAT_OLD, CHAT_NEW)
    idMaps.tags.set('tag-old', 'tag-new')

    const counts = await importFiles([], options('duplicate'), repos as never, idMaps, warnings, [libraryFile()])

    expect(counts).toEqual({ files: 1, skipped: 0 })
    expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({
      // Under the name it had in its store (a rename kept), not its upload name.
      filename: 'plate.webp',
      subfolder: 'imported',
      description: 'A plate of oysters',
      meta: expect.objectContaining({
        category: 'IMAGE', source: 'GENERATED', width: 640, height: 480, generationPrompt: 'oysters on ice',
        generationModeration: 'moderated', tags: ['tag-new'],
      }),
      // The ghost names nothing here and is dropped (the LINKED_TO rule).
      subjects: [CHAT_NEW],
    }))
    expect(idMaps.storedFiles.get('link-old')).toBe('link-new-1')
    // Filed under chat/ in its store, it lands under Uploads imported/chat/:
    // the link's path keeps that folder, and no row is written (refactor 4.17
    // Phase 8 part 2).
    expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({ folder: 'imported/chat' }))
    expect(warnings.some((w) => w.includes('were dropped'))).toBe(true)
  })

  it("files a project's file in the mapped project's store, in its folder", async () => {
    const idMaps = emptyIdMaps()
    idMaps.projects.set('proj-old', 'proj-new')

    await importFiles([], options('duplicate'), repos as never, idMaps, warnings, [
      libraryFile({ id: 'link-notes', fileName: 'notes.md', originalFileName: null, folder: 'docs/drafts', storeKind: 'project', projectId: 'proj-old' }),
    ])

    expect(fileStorageManager.uploadFile).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'notes.md', projectId: 'proj-new', folderPath: '/docs/drafts/',
    }))
    expect(idMaps.storedFiles.get('link-notes')).toBe('link-in-project')
    // Its link keeps its folder in the project's store: no `files` row
    // (refactor 4.17 Phase 8 part 2).
  })

  it('brings an older bundle\'s file record and a library_file through the same path', async () => {
    const idMaps = emptyIdMaps()

    const counts = await importFiles([legacyFile()] as never, options('duplicate'), repos as never, idMaps, warnings, [libraryFile()])

    expect(counts.files).toBe(2)
    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(2)
    expect(writeUserUploadToMountStore).toHaveBeenLastCalledWith(expect.objectContaining({
      filename: 'chart.png', description: 'The harbour chart', meta: expect.objectContaining({ category: 'IMAGE', source: 'UPLOADED' }),
    }))
    // Both of the bundle's ids now name the links this import wrote.
    expect(idMaps.storedFiles.get('link-old')).toBe('link-new-1')
    expect(idMaps.storedFiles.get('file-old')).toBe('link-new-2')
  })

  it('writes an older bundle\'s file record afresh under every strategy when no alias names a link here', async () => {
    for (const strategy of ['skip', 'overwrite'] as const) {
      jest.clearAllMocks()
      const idMaps = emptyIdMaps()

      const counts = await importFiles([legacyFile()] as never, options(strategy), repos as never, idMaps, warnings, [])

      expect(counts).toEqual({ files: 1, skipped: 0 })
      expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(1)
      expect(idMaps.storedFiles.get('file-old')).toMatch(/^link-new-/)
      // Looked up through its alias, never as a link id: the record names a retired row.
      expect(repos.docMountLinkAliases.findLinkIdByLegacyFileId).toHaveBeenCalledWith('file-old')
      expect(repos.docMountFileLinks.findByIdWithContent).not.toHaveBeenCalled()
    }
  })

  it('skips an older bundle\'s file record whose alias names a live link here, and maps its id to that link', async () => {
    repos.docMountLinkAliases.findLinkIdByLegacyFileId.mockImplementation(async (id: string) => (id === 'file-old' ? 'link-here' : null))
    repos.docMountFileLinks.findByIdWithContent.mockImplementation(async (id: string) =>
      id === 'link-here' ? { id: 'link-here', sha256: 'a'.repeat(64), fileId: 'content-here', description: null } : null)
    const idMaps = emptyIdMaps()

    const counts = await importFiles([legacyFile()] as never, options('skip'), repos as never, idMaps, warnings, [])

    expect(counts).toEqual({ files: 0, skipped: 1 })
    // No duplicate: nothing written.
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
    expect(fileStorageManager.uploadFile).not.toHaveBeenCalled()
    expect(idMaps.storedFiles.get('file-old')).toBe('link-here')
  })

  it('writes an older file record afresh when its alias names a link that is gone', async () => {
    repos.docMountLinkAliases.findLinkIdByLegacyFileId.mockResolvedValue('link-deleted')
    const idMaps = emptyIdMaps()

    const counts = await importFiles([legacyFile()] as never, options('skip'), repos as never, idMaps, warnings, [])

    expect(counts).toEqual({ files: 1, skipped: 0 })
    expect(repos.docMountFileLinks.findByIdWithContent).toHaveBeenCalledWith('link-deleted')
    expect(idMaps.storedFiles.get('file-old')).toBe('link-new-1')
  })

  it('overwrites the aliased link of an older file record in place, as a library_file\'s own link is', async () => {
    repos.docMountLinkAliases.findLinkIdByLegacyFileId.mockResolvedValue('link-here')
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({ id: 'link-here', sha256: 'a'.repeat(64), fileId: 'content-here', description: 'Old caption' })
    const idMaps = emptyIdMaps()
    idMaps.chats.set(CHAT_OLD, CHAT_NEW)

    const counts = await importFiles([legacyFile()] as never, options('overwrite'), repos as never, idMaps, warnings, [])

    expect(counts).toEqual({ files: 1, skipped: 0 })
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
    expect(repos.docMountLinkMeta.upsertLinkMeta).toHaveBeenCalledWith('link-here', {
      meta: expect.objectContaining({ category: 'IMAGE', source: 'UPLOADED' }),
    })
    expect(repos.docMountLinkMeta.addSubjects).toHaveBeenCalledWith('link-here', [CHAT_NEW])
    expect(repos.docMountBlobs.updateDescription).toHaveBeenCalledWith('blob-here', 'The harbour chart', 'link-here', expect.any(Function))
    expect(idMaps.storedFiles.get('file-old')).toBe('link-here')
  })

  it('carries a re-filed file\'s recorded folder in the new link\'s meta', async () => {
    const idMaps = emptyIdMaps()

    await importFiles([], options('duplicate'), repos as never, idMaps, warnings, [
      libraryFile({ folder: 'restored', meta: { ...libraryFile().meta, refiledFromFolder: '/story-backgrounds/' } }),
    ])

    expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ refiledFromFolder: '/story-backgrounds/' }),
    }))
  })

  it('skips a file whose link is already here and maps the bundle id to it', async () => {
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({ id: 'link-old', sha256: 'x'.repeat(64) })
    const idMaps = emptyIdMaps()

    const counts = await importFiles([], options('skip'), repos as never, idMaps, warnings, [libraryFile()])

    expect(counts).toEqual({ files: 0, skipped: 1 })
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
    expect(idMaps.storedFiles.get('link-old')).toBe('link-old')
  })

  it('overwrites a link already here in place: its meta and caption replaced, the subjects added, its bytes kept', async () => {
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({ id: 'link-old', sha256: 'x'.repeat(64), fileId: 'content-here', description: 'Old caption' })
    const idMaps = emptyIdMaps()
    idMaps.chats.set(CHAT_OLD, CHAT_NEW)

    const counts = await importFiles([], options('overwrite'), repos as never, idMaps, warnings, [libraryFile()])

    expect(counts).toEqual({ files: 1, skipped: 0 })
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
    expect(repos.docMountLinkMeta.upsertLinkMeta).toHaveBeenCalledWith('link-old', {
      meta: expect.objectContaining({ category: 'IMAGE', generationPrompt: 'oysters on ice' }),
    })
    expect(repos.docMountLinkMeta.addSubjects).toHaveBeenCalledWith('link-old', [CHAT_NEW])
    expect(repos.docMountBlobs.updateDescription).toHaveBeenCalledWith('blob-here', 'A plate of oysters', 'link-old', expect.any(Function))
    expect(idMaps.storedFiles.get('link-old')).toBe('link-old')
    // The bytes here differ from the bundle's: kept, and said so.
    expect(warnings.some((w) => w.includes('its contents were kept'))).toBe(true)
  })

  it('keeps the file and its references when only its caption cannot be saved', async () => {
    const here = { id: 'link-here', sha256: createHash('sha256').update(BYTES).digest('hex'), fileId: 'content-here', mountPointId: 'mp-uploads', description: 'Old caption' }
    repos.docMountBlobs.updateDescription.mockResolvedValue(null)
    const captionWarning = expect.stringContaining('The caption of "plate.webp" could not be saved')

    // The file the bundle names is here.
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({ ...here, id: 'link-old' })
    const overwritten = emptyIdMaps()
    expect(await importFiles([], options('overwrite'), repos as never, overwritten, warnings, [libraryFile()])).toEqual({ files: 1, skipped: 0 })
    expect(overwritten.storedFiles.get('link-old')).toBe('link-old')
    expect(warnings).toContainEqual(captionWarning)

    // Another file here holds the same contents.
    warnings.length = 0
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue(null)
    repos.docMountFileLinks.findBySha256.mockResolvedValue([here])
    const reused = emptyIdMaps()
    expect(await importFiles([], options('overwrite'), repos as never, reused, warnings, [libraryFile()])).toEqual({ files: 1, skipped: 0 })
    expect(reused.storedFiles.get('link-old')).toBe('link-here')
    expect(warnings).toContainEqual(captionWarning)
  })

  it('files a project file whose project is not here in Uploads, with a warning', async () => {
    const idMaps = emptyIdMaps()

    const counts = await importFiles([], options('duplicate'), repos as never, idMaps, warnings, [
      libraryFile({ id: 'link-notes', fileName: 'notes.md', originalFileName: null, folder: 'docs', storeKind: 'project', projectId: 'proj-elsewhere' }),
    ])

    expect(counts).toEqual({ files: 1, skipped: 0 })
    expect(fileStorageManager.uploadFile).not.toHaveBeenCalled()
    // Under its folder below imported/, with no row.
    expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({ filename: 'notes.md', subfolder: 'imported', folder: 'imported/docs' }))
    expect(idMaps.storedFiles.get('link-notes')).toBe('link-new-1')
    expect(warnings).toContain('File "notes.md" belonged to a project that is not here; it was filed in Quilltap Uploads instead.')
  })

  it('skips a library file exported without its bytes', async () => {
    const counts = await importFiles([], options('duplicate'), repos as never, emptyIdMaps(), warnings, [
      libraryFile({ dataBase64: undefined, _bytesMissing: true }),
    ])

    expect(counts).toEqual({ files: 0, skipped: 1 })
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
    expect(warnings.some((w) => w.includes('without its contents'))).toBe(true)
  })
})

describe('importFiles — content already stored here (#659)', () => {
  let repos: Record<string, any>
  let warnings: string[]
  const SHA = createHash('sha256').update(BYTES).digest('hex')
  // Held in Quilltap Uploads, where a project-less file would be written.
  const held = { id: 'link-held', fileId: 'content-held', mountPointId: 'mp-uploads', description: null, sha256: SHA }

  beforeEach(() => {
    jest.clearAllMocks()
    warnings = []
    repos = {
      chats: { findById: jest.fn().mockResolvedValue(null), getMessages: jest.fn().mockResolvedValue([]) },
      characters: { findByIdRaw: jest.fn().mockResolvedValue(null) },
      projects: { findByIdRaw: jest.fn().mockResolvedValue(null) },
      docMountFileLinks: {
        findByIdWithContent: jest.fn().mockResolvedValue(null),
        findBySha256: jest.fn().mockImplementation(async (sha: string) => (sha === SHA ? [held] : [])),
      },
      docMountLinkMeta: { upsertLinkMeta: jest.fn(), addSubjects: jest.fn(), findByLinkIds: jest.fn().mockResolvedValue(new Map()) },
      docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn().mockResolvedValue(null) },
      docMountBlobs: {
        findByFileId: jest.fn().mockResolvedValue({ id: 'blob-held' }),
        updateDescription: jest.fn().mockResolvedValue({ id: 'blob-here' }),
      },
    }
    let n = 0
    ;(writeUserUploadToMountStore as jest.Mock).mockImplementation(async () => ({
      storageKey: 'mount-blob:mp-uploads:blob-new', storedMimeType: 'image/webp', sizeBytes: BYTES.length,
      sha256: SHA, linkId: `link-new-${++n}`,
    }))
  })

  it('uses the link that already holds the bytes instead of storing a second copy', async () => {
    const idMaps = emptyIdMaps()
    const counts = await importFiles([], options('skip'), repos as never, idMaps, warnings, [libraryFile()])

    expect(counts).toEqual({ files: 1, skipped: 0 })
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
    expect(idMaps.storedFiles.get('link-old')).toBe('link-held')
    // The held link had no meta: the bundle's fills it, and its caption too.
    expect(repos.docMountLinkMeta.upsertLinkMeta).toHaveBeenCalledWith('link-held', expect.objectContaining({ meta: expect.objectContaining({ category: 'IMAGE' }) }))
    expect(repos.docMountBlobs.updateDescription).toHaveBeenCalledWith('blob-held', 'A plate of oysters', 'link-held', expect.any(Function))
    expect(warnings.some((w) => w.includes('already stored here'))).toBe(true)
  })

  it('keeps the meta a held link already has, short of overwrite', async () => {
    repos.docMountLinkMeta.findByLinkIds.mockResolvedValue(new Map([['link-held', { category: 'DOCUMENT' }]]))
    await importFiles([], options('skip'), repos as never, emptyIdMaps(), warnings, [libraryFile()])
    expect(repos.docMountLinkMeta.upsertLinkMeta).not.toHaveBeenCalled()

    await importFiles([], options('overwrite'), repos as never, emptyIdMaps(), warnings, [libraryFile()])
    expect(repos.docMountLinkMeta.upsertLinkMeta).toHaveBeenCalledWith('link-held', expect.anything())
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
  })

  it('replaces the caption a held link already has under overwrite only, and never with an empty one', async () => {
    const captioned = { ...held, description: 'Old caption' }
    repos.docMountFileLinks.findBySha256.mockResolvedValue([captioned])

    await importFiles([], options('skip'), repos as never, emptyIdMaps(), warnings, [libraryFile()])
    await importFiles([], options('overwrite'), repos as never, emptyIdMaps(), warnings, [libraryFile({ description: '' })])
    expect(repos.docMountBlobs.updateDescription).not.toHaveBeenCalled()

    await importFiles([], options('overwrite'), repos as never, emptyIdMaps(), warnings, [libraryFile()])
    expect(repos.docMountBlobs.updateDescription).toHaveBeenCalledWith('blob-held', 'A plate of oysters', 'link-held', expect.any(Function))
  })

  it('stores a copy under duplicate', async () => {
    const idMaps = emptyIdMaps()
    await importFiles([], options('duplicate'), repos as never, idMaps, warnings, [libraryFile()])
    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(1)
    expect(idMaps.storedFiles.get('link-old')).toBe('link-new-1')
  })

  it("does not reuse a link in another store for a project's file: it is written into its own project's store", async () => {
    repos.docMountFileLinks.findBySha256.mockImplementation(async (sha: string) =>
      (sha === SHA ? [{ ...held, mountPointId: 'mp-other-project-store' }] : []))
    ;(fileStorageManager.uploadFile as jest.Mock).mockResolvedValue({
      storageKey: 'mount-blob:mp-project-proj-new:blob-project', storedMimeType: 'image/webp', sizeBytes: BYTES.length,
      sha256: SHA, linkId: 'link-in-project',
    })
    const idMaps = emptyIdMaps()
    idMaps.projects.set('proj-old', 'proj-new')

    for (const strategy of ['skip', 'overwrite'] as const) {
      ;(fileStorageManager.uploadFile as jest.Mock).mockClear()
      await importFiles([], options(strategy), repos as never, idMaps, warnings, [
        libraryFile({ storeKind: 'project', projectId: 'proj-old' }),
      ])
      expect(fileStorageManager.uploadFile).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-new' }))
      expect(idMaps.storedFiles.get('link-old')).toBe('link-in-project')
      idMaps.storedFiles.clear()
    }
    expect(repos.docMountLinkMeta.upsertLinkMeta).not.toHaveBeenCalled()
  })

  it("reuses a link in the project's own store for a project's file", async () => {
    repos.docMountFileLinks.findBySha256.mockImplementation(async (sha: string) =>
      (sha === SHA ? [{ ...held, mountPointId: 'mp-project-proj-new' }] : []))
    const idMaps = emptyIdMaps()
    idMaps.projects.set('proj-old', 'proj-new')

    await importFiles([], options('skip'), repos as never, idMaps, warnings, [
      libraryFile({ storeKind: 'project', projectId: 'proj-old' }),
    ])

    expect(fileStorageManager.uploadFile).not.toHaveBeenCalled()
    expect(idMaps.storedFiles.get('link-old')).toBe('link-held')
  })

  it('does not reuse a link outside Quilltap Uploads for a project-less file', async () => {
    repos.docMountFileLinks.findBySha256.mockImplementation(async (sha: string) =>
      (sha === SHA ? [{ ...held, mountPointId: 'mp-character-vault' }] : []))
    const idMaps = emptyIdMaps()

    await importFiles([], options('skip'), repos as never, idMaps, warnings, [libraryFile()])

    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(1)
    expect(idMaps.storedFiles.get('link-old')).toBe('link-new-1')
  })

  it('does not fold two records of one bundle with the same bytes into one', async () => {
    repos.docMountFileLinks.findBySha256.mockImplementation(async () => written.map((id) => ({ ...held, id })))
    const written: string[] = []
    ;(writeUserUploadToMountStore as jest.Mock).mockImplementation(async () => {
      const linkId = `link-new-${written.length + 1}`
      written.push(linkId)
      return { storageKey: 'k', storedMimeType: 'image/webp', sizeBytes: BYTES.length, sha256: SHA, linkId }
    })
    const idMaps = emptyIdMaps()
    await importFiles([], options('skip'), repos as never, idMaps, warnings, [libraryFile(), libraryFile({ id: 'link-old-2', fileName: 'plate-copy.webp' })])
    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(2)
    expect(idMaps.storedFiles.get('link-old-2')).toBe('link-new-2')
  })
})

