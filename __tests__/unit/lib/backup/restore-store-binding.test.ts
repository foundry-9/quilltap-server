/**
 * Bug 185 — a restore must bind each character, project and group to the store
 * the archive carries for it, not mint a fresh one beside it.
 *
 * The archive carries every vault and official store (22a–22f). Before the fix
 * the restore went through the entities' create paths, which drop the archived
 * pointer and provision a fresh store, so every restored entity pointed at an
 * empty store and the archive's own sat beside it, unreferenced — in both
 * modes. These tests drive `restore()` over mocked repositories and assert the
 * contract the bug calls for: each restored entity points at the store the
 * archive gave it, nothing is minted for it, a damaged archive cannot
 * cross-link two entities, and in `new-account` mode the pointer follows the
 * store through the UUID remap.
 */

import { restore } from '@/lib/backup/restore/restore';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { getRepositories } from '@/lib/repositories/factory';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';

jest.mock('@/lib/backup/restore/archive', () => ({
  parseBackupZip: jest.fn(),
  getFileFromExtractedBackup: jest.fn(),
  getArchiveBundleFromExtractedBackup: jest.fn(),
  cleanupDir: jest.fn(),
}))

// Archive bundles are files on disk with sidecars (refactor 4.17 Phase 11).
jest.mock('@/lib/characters/archive-bundles', () => ({
  archiveBundleExistsSync: jest.fn(() => false),
  readArchiveSidecar: jest.fn(async () => null),
  writeArchiveBundleBytes: jest.fn(async () => undefined),
  writeArchiveSidecar: jest.fn(async () => undefined),
}))

jest.mock('@/lib/backup/restore/delete-service', () => ({
  deleteUserData: jest.fn(),
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

// The restore drops the memory-index cache once the rows are in.
jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: { reloadAll: jest.fn() },
}))

jest.mock('@/lib/file-storage/library-file-writer', () => ({
  writeLibraryFileBytes: jest.fn(),
}))

jest.mock('@/lib/mount-index/character-vault', () => ({
  ensureCharacterVault: jest.fn().mockResolvedValue({ mountPointId: 'mp-fresh', created: false }),
}))

jest.mock('@/lib/paths', () => ({
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-test-plugins'),
  getFilesDir: jest.fn(() => '/tmp/qt-backup-test-absent-files'),
  getThemesDir: jest.fn(() => '/tmp/qt-test-themes'),
}))

jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  isLLMLogsDegraded: jest.fn(() => true),
}))

jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  isMountIndexDegraded: jest.fn(() => true),
  getRawMountIndexDatabase: jest.fn(() => null),
}))

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}))

jest.mock('@/lib/profiles/names', () => ({
  normalizeProfileName: jest.fn((n: string) => n),
  makeUniqueProfileName: jest.fn((n: string) => n),
}))

const { getFileFromExtractedBackup, getArchiveBundleFromExtractedBackup } = jest.requireMock('@/lib/backup/restore/archive')
const archiveBundlesMock = jest.requireMock('@/lib/characters/archive-bundles')
const mockedParseBackupZip = parseBackupZip as jest.MockedFunction<typeof parseBackupZip>
const mockedGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockedWriteLibraryFileBytes = writeLibraryFileBytes as jest.MockedFunction<typeof writeLibraryFileBytes>
const mockedEnsureCharacterVault = ensureCharacterVault as jest.MockedFunction<typeof ensureCharacterVault>

const EMPTY_COLLECTIONS = [
  'characters', 'tags', 'connectionProfiles', 'imageProfiles', 'embeddingProfiles',
  'files', 'promptTemplates', 'roleplayTemplates', 'providerModels', 'projects',
  'groups', 'llmLogs', 'pluginConfigs', 'folders', 'wardrobeItems',
  'characterPluginData', 'conversationAnnotations', 'chatDocuments',
  'instanceSettings', 'embeddingStatus', 'conversationChunks', 'tfidfVocabularies',
  'textReplacementRules', 'docMountPoints', 'docMountFiles',
  'docMountDocuments', 'docMountChunks', 'docMountFileLinks', 'docMountFolders',
  'docMountBlobs', 'projectDocMountLinks', 'groupDocMountLinks',
  'groupCharacterMembers', 'vectorEntries', 'chats', 'memories', 'chatSettings',
] as const

const VAULT = '11111111-1111-4111-8111-111111111111'
const PROJECT_STORE = '22222222-2222-4222-8222-222222222222'
const GROUP_STORE = '33333333-3333-4333-8333-333333333333'
const MISSING_STORE = '44444444-4444-4444-8444-444444444444'
const CHAR_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CHAR_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PROJECT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const GROUP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

function makeBackupData(overrides: Record<string, unknown>) {
  const base: Record<string, unknown> = { manifest: { backupFormat: 3 } }
  for (const key of EMPTY_COLLECTIONS) base[key] = []
  return { ...base, ...overrides }
}

function mountPoint(id: string, storeType: string, name = `store ${id.slice(0, 4)}`) {
  return {
    id,
    name,
    basePath: '',
    mountType: 'database',
    storeType,
    includePatterns: '[]',
    excludePatterns: '[]',
    enabled: 1,
    lastScannedAt: null,
    scanStatus: 'idle',
    lastScanError: null,
    conversionStatus: 'idle',
    conversionError: null,
    fileCount: 0,
    chunkCount: 0,
    totalSizeBytes: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

/** The timestamps `character()` archives a row with (#454: they survive the restore). */
const CHARACTER_ARCHIVED_AT = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }

function character(id: string, name: string, vault: string | null) {
  return {
    id,
    userId: 'source-user',
    name,
    characterDocumentMountPointId: vault,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function primeArchive(data: Record<string, unknown>) {
  mockedParseBackupZip.mockResolvedValue({
    data: data as never,
    extractDir: '/tmp/qt-test-extract',
    rootFolder: '',
  })
}

/** A repo stand-in whose unlisted methods are auto-created jest.fns. */
function repoStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>()
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return target[prop]
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue([]))
      return cache.get(prop)
    },
  })
}

const echo = () =>
  jest.fn().mockImplementation((data: Record<string, unknown>, ...rest: unknown[]) => {
    const opts = rest[rest.length - 1] as { id?: string } | undefined
    return Promise.resolve({ ...data, id: opts?.id ?? 'generated' })
  })

function buildRepoMocks() {
  const order: string[] = []
  const track = <T extends jest.Mock>(label: string, fn: T): T => {
    const wrapped = jest.fn((...args: unknown[]) => {
      order.push(label)
      return fn(...args)
    })
    return wrapped as unknown as T
  }

  const characterCreate = echo()
  const characterCreateBound = echo()
  const characterProvision = jest.fn().mockResolvedValue('mp-fresh')
  const projectCreate = echo()
  // Whether a project a replayed file row names is here (restore reads the raw row).
  const projectFindByIdRaw = jest.fn().mockImplementation(async (id: string) => ({ id }))
  const projectCreateBound = echo()
  const projectProvision = jest.fn().mockResolvedValue('fresh-project-store')
  const groupCreate = echo()
  const groupCreateBound = echo()
  const groupProvision = jest.fn().mockResolvedValue('fresh-group-store')
  const memoriesCreate = echo()
  const filesCreate = echo()
  const docMountPointsCreate = echo()
  const docMountPointsFindAll = jest.fn().mockResolvedValue([])
  const projectDocMountLinksCreate = track('projectDocMountLinks.create', echo())

  const userRepos = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === 'characters') return repoStub({ create: characterCreate })
      if (prop === 'projects') return repoStub({ create: projectCreate, findByIdRaw: projectFindByIdRaw })
      if (prop === 'groups') return repoStub({ create: groupCreate })
      if (prop === 'files') return repoStub({ create: filesCreate })
      if (prop === 'connections') return repoStub({ findAll: jest.fn().mockResolvedValue([]) })
      return repoStub()
    },
  })

  const globalRepos = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === 'characters')
        return repoStub({ createBoundToStore: characterCreateBound, provisionOfficialStore: characterProvision, findByIdRaw: jest.fn().mockResolvedValue(null) })
      if (prop === 'projects') return repoStub({ createBoundToStore: projectCreateBound, provisionOfficialStore: projectProvision })
      if (prop === 'groups') return repoStub({ createBoundToStore: groupCreateBound, provisionOfficialStore: groupProvision })
      if (prop === 'memories') return repoStub({ create: memoriesCreate })
      if (prop === 'docMountPoints') return repoStub({ create: docMountPointsCreate, findAll: docMountPointsFindAll })
      if (prop === 'projectDocMountLinks') return repoStub({ create: projectDocMountLinksCreate })
      return repoStub()
    },
  })

  mockedGetRepositories.mockReturnValue(plainRepositoryMocks(globalRepos, userRepos) as never)

  mockedWriteLibraryFileBytes.mockImplementation(async () => {
    order.push('writeLibraryFileBytes')
    return { storageKey: 'mount-blob:fresh:blob', storedMimeType: 'image/webp', sizeBytes: 3, sha256: 'abc', linkId: 'link-fresh' }
  })
  getFileFromExtractedBackup.mockResolvedValue(Buffer.from('abc'))

  return {
    order,
    characterCreate,
    characterCreateBound,
    characterProvision,
    projectCreate,
    projectFindByIdRaw,
    projectCreateBound,
    projectProvision,
    groupCreate,
    groupCreateBound,
    groupProvision,
    memoriesCreate,
    filesCreate,
    docMountPointsCreate,
    docMountPointsFindAll,
  }
}

describe('restore binds entities to their archived stores (bug 185)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('replace mode: a character, project and group keep their archived stores and nothing is minted', async () => {
    const mocks = buildRepoMocks()
    primeArchive(
      makeBackupData({
        docMountPoints: [
          mountPoint(VAULT, 'character'),
          mountPoint(PROJECT_STORE, 'documents'),
          mountPoint(GROUP_STORE, 'documents'),
        ],
        characters: [character(CHAR_A, 'Friday', VAULT)],
        projects: [{ id: PROJECT, name: 'Severed', officialMountPointId: PROJECT_STORE }],
        groups: [{ id: GROUP, name: 'The Household', officialMountPointId: GROUP_STORE }],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mocks.characterCreate).not.toHaveBeenCalled()
    expect(mocks.projectCreate).not.toHaveBeenCalled()
    expect(mocks.groupCreate).not.toHaveBeenCalled()

    expect(mocks.characterCreateBound).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Friday' }),
      VAULT,
      { id: CHAR_A, ...CHARACTER_ARCHIVED_AT }
    )
    expect(mocks.projectCreateBound).toHaveBeenCalledWith(expect.objectContaining({ name: 'Severed' }), PROJECT_STORE, { id: PROJECT })
    expect(mocks.groupCreateBound).toHaveBeenCalledWith(expect.objectContaining({ name: 'The Household' }), GROUP_STORE, { id: GROUP })

    // The stores arrived, so none was re-provisioned.
    expect(mockedEnsureCharacterVault).not.toHaveBeenCalled()
    expect(mocks.projectProvision).not.toHaveBeenCalled()
    expect(mocks.groupProvision).not.toHaveBeenCalled()
    expect(summary.warnings.filter((w) => /fresh/.test(w))).toEqual([])
  })

  it('new-account mode: the pointer follows its store through the UUID remap', async () => {
    const mocks = buildRepoMocks()
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(VAULT, 'character'), mountPoint(PROJECT_STORE, 'documents'), mountPoint(GROUP_STORE, 'documents')],
        characters: [character(CHAR_A, 'Friday', VAULT)],
        projects: [{ id: PROJECT, name: 'Severed', officialMountPointId: PROJECT_STORE }],
        groups: [{ id: GROUP, name: 'The Household', officialMountPointId: GROUP_STORE }],
      })
    )

    await restore('/tmp/backup.zip', { mode: 'new-account' })

    // Each store's row is restored under a new id …
    const restoredStoreIds = mocks.docMountPointsCreate.mock.calls.map((call) => (call[1] as { id: string }).id)
    expect(restoredStoreIds).toHaveLength(3)
    expect(restoredStoreIds).not.toContain(VAULT)
    const [newVault, newProjectStore, newGroupStore] = restoredStoreIds

    // … and each entity is bound to exactly that id, not the stale original.
    expect(mocks.characterCreate).not.toHaveBeenCalled()
    expect(mocks.characterCreateBound.mock.calls[0][1]).toBe(newVault)
    expect(mocks.projectCreateBound.mock.calls[0][1]).toBe(newProjectStore)
    expect(mocks.groupCreateBound.mock.calls[0][1]).toBe(newGroupStore)
    expect(mocks.characterCreateBound.mock.calls[0][0]).toMatchObject({ characterDocumentMountPointId: newVault })
  })

  it('new-account mode: a store whose name the instance already uses arrives under a free name (bug 186)', async () => {
    const mocks = buildRepoMocks()
    mocks.docMountPointsFindAll.mockResolvedValue([{ id: 'existing', name: 'Friday Character Vault' }])
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(VAULT, 'character', 'friday character vault'), mountPoint(PROJECT_STORE, 'documents', 'Severed Papers')],
        characters: [character(CHAR_A, 'Friday', VAULT)],
      })
    )

    await restore('/tmp/backup.zip', { mode: 'new-account' })

    expect(mocks.docMountPointsCreate.mock.calls.map((call) => (call[0] as { name: string }).name)).toEqual([
      'friday character vault (2)',
      'Severed Papers',
    ])
    // The archive's createdAt rides along: a retired vault is stamped with it.
    expect(mocks.docMountPointsCreate.mock.calls[0][1]).toMatchObject({ createdAt: '2026-01-01T00:00:00.000Z' })
  })

  it('first claim wins: a second entity naming the same store falls back to a fresh one with a warning', async () => {
    const mocks = buildRepoMocks()
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(VAULT, 'character')],
        characters: [character(CHAR_A, 'Friday', VAULT), character(CHAR_B, 'Laura', VAULT)],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mocks.characterCreateBound).toHaveBeenCalledTimes(1)
    expect(mocks.characterCreateBound.mock.calls[0][2]).toEqual({ id: CHAR_A, ...CHARACTER_ARCHIVED_AT })
    expect(mocks.characterCreate).toHaveBeenCalledTimes(1)
    expect(mocks.characterCreate.mock.calls[0][1]).toEqual({ id: CHAR_B, ...CHARACTER_ARCHIVED_AT })
    expect(summary.warnings.some((w) => w.includes('"Laura"') && w.includes('already claimed'))).toBe(true)
  })

  it('falls back to a fresh store when the archive does not carry the one pointed at, or it is the wrong kind', async () => {
    const mocks = buildRepoMocks()
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(PROJECT_STORE, 'documents')],
        characters: [character(CHAR_A, 'Friday', MISSING_STORE), character(CHAR_B, 'Laura', PROJECT_STORE)],
        projects: [{ id: PROJECT, name: 'Severed', officialMountPointId: null }],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mocks.characterCreateBound).not.toHaveBeenCalled()
    expect(mocks.characterCreate).toHaveBeenCalledTimes(2)
    // A project with no pointer at all is an ordinary create, and no warning.
    expect(mocks.projectCreate).toHaveBeenCalledTimes(1)
    expect(summary.warnings.filter((w) => /fresh, empty store/.test(w))).toEqual([
      'The character "Friday" was given a fresh, empty store because the backup does not carry the store it pointed at',
      'The character "Laura" was given a fresh, empty store because the store it pointed at is the wrong kind',
    ])
  })

  it('re-provisions a bound entity whose archived store row failed to restore', async () => {
    const mocks = buildRepoMocks()
    mocks.docMountPointsCreate.mockRejectedValue(new Error('schema says no'))
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(VAULT, 'character'), mountPoint(PROJECT_STORE, 'documents'), mountPoint(GROUP_STORE, 'documents')],
        characters: [character(CHAR_A, 'Friday', VAULT)],
        projects: [{ id: PROJECT, name: 'Severed', officialMountPointId: PROJECT_STORE }],
        groups: [{ id: GROUP, name: 'The Household', officialMountPointId: GROUP_STORE }],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    // The backup's own record (with its content) gets a fresh vault, through
    // the same provisioning a create performs.
    expect(mocks.characterProvision).toHaveBeenCalledWith(
      expect.objectContaining({ id: CHAR_A, characterDocumentMountPointId: null })
    )
    expect(mocks.projectProvision).toHaveBeenCalledWith(expect.objectContaining({ id: PROJECT }))
    expect(mocks.groupProvision).toHaveBeenCalledWith(expect.objectContaining({ id: GROUP }))
    expect(summary.warnings).toEqual(
      expect.arrayContaining([
        'The character "Friday" was given a fresh vault because its own could not be restored',
        'The project "Severed" was given a fresh store because its own could not be restored',
        'The group "The Household" was given a fresh store because its own could not be restored',
      ])
    )
  })

  it('never provisions a vault for an archived character whose vault failed to restore', async () => {
    const mocks = buildRepoMocks()
    mocks.docMountPointsCreate.mockRejectedValue(new Error('schema says no'))
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(VAULT, 'character')],
        characters: [{ ...character(CHAR_A, 'Friday', VAULT), archivedAt: '2026-08-10T00:00:00.000Z' }],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mocks.characterCreateBound).toHaveBeenCalledTimes(1)
    expect(mockedEnsureCharacterVault).not.toHaveBeenCalled()
    expect(summary.warnings.some((w) => w.includes('archived character "Friday"'))).toBe(true)
  })

  it('restores memories of a bound character without reading it through the vault overlay', async () => {
    const mocks = buildRepoMocks()
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(VAULT, 'character')],
        characters: [character(CHAR_A, 'Friday', VAULT)],
        memories: [
          { id: 'mem-1', characterId: CHAR_A, content: 'Tea at four.', tags: [], keywords: [], relatedMemoryIds: [] },
          { id: 'mem-2', characterId: CHAR_B, content: 'A stranger.', tags: [], keywords: [], relatedMemoryIds: [] },
        ],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mocks.memoriesCreate).toHaveBeenCalledTimes(1)
    expect(mocks.memoriesCreate.mock.calls[0][1]).toEqual({ id: 'mem-1' })
    expect(summary.memories).toBe(1)
    expect(summary.warnings.some((w) => w.includes('Character not found or access denied'))).toBe(true)
  })

  it('skips a bound project\'s carried file rows, and replays the rest only after its links are restored', async () => {
    const mocks = buildRepoMocks()
    const blobId = '55555555-5555-4555-8555-555555555555'
    const carriedKey = `mount-blob:${PROJECT_STORE}:${blobId}`
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(PROJECT_STORE, 'documents')],
        docMountBlobs: [{ id: blobId, fileId: 'df-1', sha256: 'carried-sha', sizeBytes: 3, storedMimeType: 'image/webp' }],
        projects: [{ id: PROJECT, name: 'Severed', officialMountPointId: PROJECT_STORE }],
        projectDocMountLinks: [{ id: 'pl-1', projectId: PROJECT, mountPointId: PROJECT_STORE }],
        files: [
          { id: 'file-carried', projectId: PROJECT, originalFilename: 'map.webp', mimeType: 'image/webp', storageKey: carriedKey },
          { id: 'file-loose', projectId: PROJECT, originalFilename: 'notes.txt', mimeType: 'text/plain', storageKey: 'legacy/notes.txt', category: 'DOCUMENT', source: 'UPLOADED' },
        ],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    // The carried file is never re-ingested (the fold maps it to the archived
    // link that holds its bytes), and no `files` row is written for either
    // (refactor 4.17 Phase 11).
    expect(mocks.filesCreate).not.toHaveBeenCalled()

    // The other is replayed once, after the project's link exists, filed for
    // its project as a subject too.
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledTimes(1)
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({ filename: 'notes.txt', projectId: PROJECT }))
    expect(mockedWriteLibraryFileBytes.mock.calls[0][0].subjects).toContain(PROJECT)
    expect(mocks.order).toEqual(['projectDocMountLinks.create', 'writeLibraryFileBytes'])
    expect(summary.files).toBe(1)
  })
})

describe('restore replays a file row\'s meta beside its new link (refactor 4.17 Phase 7)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('passes the library writer the row\'s category, source, tags and linkedTo as subjects', async () => {
    buildRepoMocks()
    primeArchive(
      makeBackupData({
        characters: [character(CHAR_A, 'Tess', null)],
        files: [
          {
            id: 'file-loose',
            projectId: null,
            originalFilename: 'notes.txt',
            mimeType: 'text/plain',
            storageKey: 'legacy/notes.txt',
            category: 'DOCUMENT',
            source: 'UPLOADED',
            linkedTo: [CHAR_A],
            tags: [CHAR_B],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledTimes(1)
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'notes.txt',
      meta: expect.objectContaining({ category: 'DOCUMENT', source: 'UPLOADED', tags: [CHAR_B] }),
      subjects: [CHAR_A],
    }))
  })
})

describe('plugins in a backup', () => {
  it('are never installed; their names are reported instead', async () => {
    const realFs = jest.requireActual('fs') as typeof import('fs')
    const realOs = jest.requireActual('os') as typeof import('os')
    const realPath = jest.requireActual('path') as typeof import('path')
    const extractDir = realFs.mkdtempSync(realPath.join(realOs.tmpdir(), 'qt-restore-plugins-'))
    realFs.mkdirSync(realPath.join(extractDir, 'plugins', 'npm', 'qtap-plugin-example'), { recursive: true })
    realFs.writeFileSync(realPath.join(extractDir, 'plugins', 'npm', 'qtap-plugin-example', 'index.js'), '')
    try {
      buildRepoMocks()
      mockedParseBackupZip.mockResolvedValue({ data: makeBackupData({}) as never, extractDir, rootFolder: '' })

      const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

      expect(summary.npmPlugins).toBe(0)
      expect(summary.npmPluginNames).toEqual(['qtap-plugin-example'])
      expect(summary.warnings.some((w) => w.includes('qtap-plugin-example'))).toBe(true)
      expect(realFs.existsSync('/tmp/qt-test-plugins/qtap-plugin-example')).toBe(false)
    } finally {
      realFs.rmSync(extractDir, { recursive: true, force: true })
    }
  })
})

describe('restore of a backup made before 4.19 writes no files row (refactor 4.17 Phase 11)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('leaves out rows whose bytes are neither in the backup nor on this instance, with one warning giving the count', async () => {
    const mocks = buildRepoMocks()
    getFileFromExtractedBackup.mockResolvedValue(null)
    primeArchive(
      makeBackupData({
        files: [
          { id: 'file-lost-1', projectId: null, originalFilename: 'lost.webp', mimeType: 'image/webp', storageKey: 'legacy/lost.webp', category: 'IMAGE', source: 'UPLOADED' },
          { id: 'file-lost-2', projectId: null, originalFilename: 'gone.md', mimeType: 'text/markdown', storageKey: 'legacy/gone.md', category: 'DOCUMENT', source: 'UPLOADED' },
        ],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mockedWriteLibraryFileBytes).not.toHaveBeenCalled()
    expect(mocks.filesCreate).not.toHaveBeenCalled()
    expect(summary.warnings).toContain(
      '2 file(s) the backup listed were left out: 2 had their contents neither in the backup nor on this instance'
    )
    expect(summary.files).toBe(0)
  })

  it('replays a project-less row under restored/ with its caption and the folder it recorded, and writes no row', async () => {
    const mocks = buildRepoMocks()
    primeArchive(
      makeBackupData({
        files: [{
          id: 'file-backdrop', projectId: null, originalFilename: 'dusk.webp', mimeType: 'image/webp', storageKey: 'legacy/dusk.webp',
          category: 'IMAGE', source: 'GENERATED', folderPath: '/story-backgrounds/', description: 'The harbour at dusk', linkedTo: [], tags: [],
        }],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mocks.filesCreate).not.toHaveBeenCalled()
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'dusk.webp',
      subfolder: 'restored',
      description: 'The harbour at dusk',
      meta: expect.objectContaining({ category: 'IMAGE', source: 'GENERATED', refiledFromFolder: '/story-backgrounds/' }),
    }))
    expect(summary.files).toBe(1)
  })

  it('counts a carried row no archived link holds in the one warning about files left out', async () => {
    buildRepoMocks()
    getFileFromExtractedBackup.mockResolvedValue(null)
    const blobId = '55555555-5555-4555-8555-555555555555'
    primeArchive(
      makeBackupData({
        docMountPoints: [mountPoint(PROJECT_STORE, 'documents')],
        docMountBlobs: [{ id: blobId, fileId: 'df-1', sha256: 'carried-sha', sizeBytes: 3, storedMimeType: 'image/webp' }],
        // No link holds the blob's content: the upload was deleted from its
        // store on the source instance while its row stayed.
        files: [
          { id: 'file-unlinked', projectId: null, originalFilename: 'map.webp', mimeType: 'image/webp', storageKey: `mount-blob:${PROJECT_STORE}:${blobId}`, category: 'IMAGE', source: 'UPLOADED' },
          { id: 'file-lost', projectId: null, originalFilename: 'lost.md', mimeType: 'text/markdown', storageKey: 'legacy/lost.md', category: 'DOCUMENT', source: 'UPLOADED' },
        ],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mockedWriteLibraryFileBytes).not.toHaveBeenCalled()
    expect(summary.warnings).toContain(
      '2 file(s) the backup listed were left out: 1 had their contents neither in the backup nor on this instance, ' +
        'and 1 named a file the instance the backup came from no longer had'
    )
    expect(summary.warnings.filter((w) => w.includes('were left out:'))).toHaveLength(1)
  })

  it('replays a row whose project is not here into Uploads restored/, naming no project subject', async () => {
    const mocks = buildRepoMocks()
    const ABSENT = '99999999-9999-4999-8999-999999999999'
    mocks.projectFindByIdRaw.mockResolvedValue(null)
    primeArchive(
      makeBackupData({
        files: [{
          id: 'file-orphan', projectId: ABSENT, originalFilename: 'notes.md', mimeType: 'text/markdown', storageKey: `${ABSENT}/drafts/notes.md`,
          category: 'DOCUMENT', source: 'UPLOADED', folderPath: '/drafts/', linkedTo: [], tags: [],
        }],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mocks.projectFindByIdRaw).toHaveBeenCalledWith(ABSENT)
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledTimes(1)
    const arg = mockedWriteLibraryFileBytes.mock.calls[0][0]
    expect(arg).toMatchObject({ filename: 'notes.md', projectId: null, subfolder: 'restored' })
    expect(arg.subjects ?? []).not.toContain(ABSENT)
    expect(arg.meta).toMatchObject({ refiledFromFolder: '/drafts/' })
    expect(summary.warnings).toContain('1 file(s) the backup filed for a project that is not here were put in Quilltap Uploads, under restored/')
    expect(summary.files).toBe(1)
  })

  it('restores an older backup\'s ARCHIVE row as a bundle with its sidecar', async () => {
    buildRepoMocks()
    const BUNDLE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    const sidecar = {
      id: BUNDLE, sha256: 'f'.repeat(64), size: 3, originalFilename: 'Bertie.qtap', mimeType: 'application/octet-stream',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    getArchiveBundleFromExtractedBackup.mockResolvedValue(Buffer.from('enc'))
    primeArchive(makeBackupData({ archiveBundles: [{ sidecar, bytesKeys: [`${BUNDLE}/character-archive.qtap`] }] }))

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(archiveBundlesMock.writeArchiveBundleBytes).toHaveBeenCalledWith(BUNDLE, Buffer.from('enc'))
    expect(archiveBundlesMock.writeArchiveSidecar).toHaveBeenCalledWith(sidecar)
    expect(summary.archiveBundles).toBe(1)
    expect(mockedWriteLibraryFileBytes).not.toHaveBeenCalled()
  })

  it('keeps a bundle already here, and warns for one whose bytes the backup lacks', async () => {
    buildRepoMocks()
    const HERE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01'
    const MISSING = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02'
    const sidecarOf = (id: string) => ({
      id, sha256: 'f'.repeat(64), size: 3, originalFilename: `${id}.qtap`, mimeType: 'application/octet-stream',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    })
    archiveBundlesMock.archiveBundleExistsSync.mockImplementation((id: string) => id === HERE)
    archiveBundlesMock.readArchiveSidecar.mockResolvedValue(sidecarOf(HERE))
    getArchiveBundleFromExtractedBackup.mockResolvedValue(null)
    primeArchive(makeBackupData({
      archiveBundles: [HERE, MISSING].map((id) => ({ sidecar: sidecarOf(id), bytesKeys: [`${id}/character-archive.qtap`] })),
    }))

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(archiveBundlesMock.writeArchiveBundleBytes).not.toHaveBeenCalled()
    expect(archiveBundlesMock.writeArchiveSidecar).not.toHaveBeenCalled()
    expect(summary.archiveBundles).toBe(0)
    expect(summary.warnings).toContain('1 archived character bundle(s) were described in the backup without their contents and were left out')
    archiveBundlesMock.archiveBundleExistsSync.mockImplementation(() => false)
    archiveBundlesMock.readArchiveSidecar.mockResolvedValue(null)
  })

  it('new-account mode: a bundle takes a new id, and the character\'s archiveFileId follows it', async () => {
    const mocks = buildRepoMocks()
    const BUNDLE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    const sidecar = {
      id: BUNDLE, sha256: 'f'.repeat(64), size: 3, originalFilename: 'Bertie.qtap', mimeType: 'application/octet-stream',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    getArchiveBundleFromExtractedBackup.mockResolvedValue(Buffer.from('enc'))
    primeArchive(makeBackupData({
      characters: [{ ...character(CHAR_A, 'Bertie', null), archiveFileId: BUNDLE }],
      archiveBundles: [{ sidecar, bytesKeys: [`${BUNDLE}/character-archive.qtap`] }],
    }))

    await restore('/tmp/backup.zip', { mode: 'new-account' })

    const [writtenId] = archiveBundlesMock.writeArchiveBundleBytes.mock.calls[0]
    expect(writtenId).not.toBe(BUNDLE)
    expect(archiveBundlesMock.writeArchiveSidecar).toHaveBeenCalledWith({ ...sidecar, id: writtenId })
    // The bundle's bytes are read from the backup's own key, never the remapped one.
    expect(getArchiveBundleFromExtractedBackup.mock.calls[0][1].bytesKeys).toEqual([`${BUNDLE}/character-archive.qtap`])
    expect(mocks.characterCreate.mock.calls[0][0]).toMatchObject({ archiveFileId: writtenId })
  })
})

describe('restore of a store-less project\'s legacy directory (4.19 backups)', () => {
  const realFs = jest.requireActual('fs') as typeof import('fs')
  const realOs = jest.requireActual('os') as typeof import('os')
  const realPath = jest.requireActual('path') as typeof import('path')
  let extractDir: string

  beforeEach(() => {
    jest.clearAllMocks()
    extractDir = realFs.mkdtempSync(realPath.join(realOs.tmpdir(), 'qt-legacy-project-files-'))
    for (const [rel, text] of [['notes.md', 'the tide tables'], ['drafts/chapter-1.md', 'It was a dark and stormy night']]) {
      const abs = realPath.join(extractDir, 'files', PROJECT, rel)
      realFs.mkdirSync(realPath.dirname(abs), { recursive: true })
      realFs.writeFileSync(abs, text)
    }
  })

  afterEach(() => {
    realFs.rmSync(extractDir, { recursive: true, force: true })
  })

  const legacyProjectFiles = () => [
    { projectId: PROJECT, relativePath: 'drafts/chapter-1.md', size: 30, bytesKey: `${PROJECT}/drafts/chapter-1.md` },
    { projectId: PROJECT, relativePath: 'notes.md', size: 15, bytesKey: `${PROJECT}/notes.md` },
    // Listed, but not in the archive.
    { projectId: PROJECT, relativePath: 'missing.md', size: 3, bytesKey: `${PROJECT}/missing.md` },
  ]

  function prime() {
    mockedParseBackupZip.mockResolvedValue({
      data: makeBackupData({
        projects: [{ id: PROJECT, name: 'Severed', officialMountPointId: null }],
        legacyProjectFiles: legacyProjectFiles(),
      }) as never,
      extractDir,
      rootFolder: '',
    })
  }

  it('replace mode: writes each file into its project\'s (fresh) store at the same relative path', async () => {
    const mocks = buildRepoMocks()
    prime()

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    // The project, which named no store, was given a fresh one.
    expect(mocks.projectCreate).toHaveBeenCalledTimes(1)
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledTimes(2)
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'chapter-1.md', projectId: PROJECT, folderPath: '/drafts/', content: Buffer.from('It was a dark and stormy night'),
      meta: expect.objectContaining({ category: 'DOCUMENT', source: 'UPLOADED' }),
    }))
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'notes.md', projectId: PROJECT, folderPath: '/', content: Buffer.from('the tide tables'),
    }))
    expect(summary.warnings).toContain('1 project file(s) the backup listed were not in it and were left out')
    expect(summary.files).toBe(2)
  })

  it('new-account mode: the files follow their project\'s new id, read from the backup\'s own paths', async () => {
    const mocks = buildRepoMocks()
    prime()

    await restore('/tmp/backup.zip', { mode: 'new-account' })

    const newProjectId = (mocks.projectCreate.mock.calls[0][1] as { id: string }).id
    expect(newProjectId).not.toBe(PROJECT)
    expect(mockedWriteLibraryFileBytes).toHaveBeenCalledTimes(2)
    for (const [arg] of mockedWriteLibraryFileBytes.mock.calls) {
      expect(arg.projectId).toBe(newProjectId)
    }
  })
})

