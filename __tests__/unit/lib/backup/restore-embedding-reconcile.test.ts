/**
 * Restore must reconcile — and, for a compact archive, rebuild.
 *
 * `restore()` used to end after applying instance settings, with no reindex or
 * reconcile of any kind: a restored corpus was repaired only by the *next
 * boot's* sweep. Fine for restoring a backup onto the machine that made it;
 * wrong for `new-account` mode, and wrong for any instance whose default
 * embedding profile differs from the archive's — the vectors mean nothing
 * under a different standard and nothing noticed until a restart.
 *
 * A compact archive is the harder case: it carries no vectors at all, and the
 * reconcile deliberately ignores *absent* chunk rows (it repairs
 * non-conforming ones), so it alone would leave search quietly cold. That
 * archive gets an explicit full re-index, enqueued before the reconcile so the
 * reconcile's own dedup sees it rather than stacking a second job.
 */

import { restore } from '@/lib/backup/restore/restore'
import { parseBackupZip } from '@/lib/backup/restore/archive'
import { getRepositories } from '@/lib/repositories/factory'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'
import { reconcileConversationRendering } from '@/lib/startup/reconcile-conversation-rendering'
import { reconcileEmbeddingDimensions } from '@/lib/startup/reconcile-embedding-dimensions'
import { enqueueEmbeddingRefit, enqueueEmbeddingReindexAll } from '@/lib/background-jobs/queue-service'
import { getDefaultEmbeddingProfile } from '@/lib/embedding/embedding-service'
import { deleteUserData } from '@/lib/backup/restore/delete-service'
import type { RestoreOptions } from '@/lib/backup/types'

/**
 * Both real modes reach the post-restore repair; every check runs under each.
 * `replace`'s wipe (`deleteUserData`) is mocked, and `new-account`'s id remap
 * has nothing to remap in these otherwise-empty archives.
 */
const MODES: ReadonlyArray<RestoreOptions['mode']> = ['replace', 'new-account']

jest.mock('@/lib/backup/restore/archive', () => ({
  parseBackupZip: jest.fn(),
  getFileFromExtractedBackup: jest.fn(),
  cleanupDir: jest.fn(),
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

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { listUserFiles: jest.fn(), uploadFile: jest.fn() },
}))

jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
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

jest.mock('@/lib/startup/reconcile-embedding-dimensions', () => ({
  reconcileEmbeddingDimensions: jest.fn(),
}))

jest.mock('@/lib/startup/reconcile-conversation-rendering', () => ({
  reconcileConversationRendering: jest.fn(),
}))

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueEmbeddingReindexAll: jest.fn(),
  enqueueEmbeddingRefit: jest.fn(),
}))

jest.mock('@/lib/embedding/embedding-service', () => ({
  getDefaultEmbeddingProfile: jest.fn(),
  invalidateAllEmbeddings: jest.fn(async () => 0),
}))

const mockedParseBackupZip = parseBackupZip as jest.MockedFunction<typeof parseBackupZip>
const mockedReconcile = reconcileEmbeddingDimensions as jest.MockedFunction<
  typeof reconcileEmbeddingDimensions
>

const EMPTY_COLLECTIONS = [
  'characters', 'tags', 'connectionProfiles', 'imageProfiles', 'embeddingProfiles',
  'files', 'promptTemplates', 'roleplayTemplates', 'providerModels', 'projects',
  'groups', 'llmLogs', 'pluginConfigs', 'folders', 'wardrobeItems',
  'characterPluginData', 'conversationAnnotations', 'chatDocuments',
  'instanceSettings', 'embeddingStatus', 'conversationChunks', 'tfidfVocabularies',
  'textReplacementRules', 'docMountPoints', 'docMountFiles',
  'docMountDocuments', 'docMountChunks', 'docMountFileLinks', 'docMountFolders',
  'docMountBlobs', 'projectDocMountLinks', 'groupDocMountLinks',
  'groupCharacterMembers', 'vectorEntries',
] as const

function makeBackupData(manifest: Record<string, unknown>) {
  const base: Record<string, unknown> = {
    manifest,
    chats: [],
    memories: [],
    chatSettings: [],
  }
  for (const key of EMPTY_COLLECTIONS) base[key] = []
  return base
}

/** A repo stand-in whose every accessed method is an auto-created jest.fn. */
function repoStub() {
  const cache = new Map<string, unknown>()
  return new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue([]))
      return cache.get(prop)
    },
  })
}

const CLEAN_RECONCILE = {
  targetDimensions: 1536,
  skippedReason: null,
  mismatched: { memories: 0, conversationChunks: 0, helpDocs: 0, mountChunks: 0 },
  reindexEnqueued: false,
}

/** Repositories a case answers for itself; the rest are `repoStub`s. */
let answering: Record<string, unknown> = {}

function primeArchive(manifest: Record<string, unknown>) {
  mockedParseBackupZip.mockResolvedValue({
    data: makeBackupData(manifest) as never,
    extractDir: '/tmp/qt-test-extract',
    rootFolder: '',
  })
}

describe.each(MODES)('restore (%s) — post-restore embedding repair', (mode) => {
  beforeEach(() => {
    jest.clearAllMocks()
    answering = {}
    ;(getRepositories as jest.Mock).mockReturnValue(
      plainRepositoryMocks(
        new Proxy({} as Record<string, unknown>, { get: (_t, key: string) => answering[key] ?? repoStub() }),
        new Proxy({} as Record<string, unknown>, { get: () => repoStub() }),
      ) as never
    )
    mockedReconcile.mockResolvedValue(CLEAN_RECONCILE as never)
    ;(getDefaultEmbeddingProfile as jest.Mock).mockResolvedValue({ id: 'profile-1' })
  })

  it('runs the reconcile exactly once and records the result in the summary', async () => {
    primeArchive({ backupFormat: 4 })

    const summary = await restore('/tmp/backup.zip', { mode })

    expect(mockedReconcile).toHaveBeenCalledTimes(1)
    expect(summary.embeddingReconcile).toEqual({
      targetDimensions: 1536,
      skippedReason: null,
      reindexEnqueued: false,
    })
    // A clean pass is silent — no warning noise for the ordinary case.
    expect(summary.warnings.some((w) => w.includes('Embedding reconcile'))).toBe(false)
  })

  it('warns when the reconcile could not run', async () => {
    primeArchive({ backupFormat: 4 })
    mockedReconcile.mockResolvedValue({
      ...CLEAN_RECONCILE,
      targetDimensions: null,
      skippedReason: 'no-profile',
    } as never)

    const summary = await restore('/tmp/backup.zip', { mode })

    expect(summary.embeddingReconcile?.skippedReason).toBe('no-profile')
    expect(summary.warnings.some((w) => w.includes('no-profile'))).toBe(true)
  })

  it.each([
    ['memories', { memories: 3 }],
    ['conversation chunks', { conversationChunks: 2 }],
    ['document-store chunks', { mountChunks: 1 }],
    ['memories beside the help pages', { memories: 3, helpDocs: 40 }],
  ])('says restored embeddings did not match when %s did not', async (_what, mismatched) => {
    primeArchive({ backupFormat: 4 })
    mockedReconcile.mockResolvedValue({
      ...CLEAN_RECONCILE,
      mismatched: { ...CLEAN_RECONCILE.mismatched, ...mismatched },
      reindexEnqueued: true,
    } as never)

    const { warnings } = await restore('/tmp/backup.zip', { mode })

    expect(warnings.filter((w) => w.includes('Some restored embeddings did not match'))).toHaveLength(1)
    expect(warnings.some((w) => w.includes('help pages'))).toBe(false)
  })

  // The help pages are the instance's own; no backup carries them (#990).
  it('does not blame the backup when only this instance\'s help pages did not match', async () => {
    primeArchive({ backupFormat: 4 })
    mockedReconcile.mockResolvedValue({
      ...CLEAN_RECONCILE,
      mismatched: { ...CLEAN_RECONCILE.mismatched, helpDocs: 40 },
      reindexEnqueued: true,
    } as never)

    const summary = await restore('/tmp/backup.zip', { mode })

    expect(summary.warnings.some((w) => w.includes('restored embeddings'))).toBe(false)
    expect(summary.warnings.filter((w) => w.includes('own help pages are being re-indexed'))).toHaveLength(1)
    expect(summary.embeddingReconcile?.reindexEnqueued).toBe(true)
  })

  it('does not queue a full re-index for an ordinary archive', async () => {
    primeArchive({ backupFormat: 4 })

    await restore('/tmp/backup.zip', { mode })

    expect(enqueueEmbeddingReindexAll).not.toHaveBeenCalled()
  })

  it('queues one full re-index for a compact archive, before the reconcile', async () => {
    primeArchive({ backupFormat: 4, compact: true })

    const summary = await restore('/tmp/backup.zip', { mode })

    expect(enqueueEmbeddingReindexAll).toHaveBeenCalledTimes(1)
    expect(enqueueEmbeddingReindexAll).toHaveBeenCalledWith({ profileId: 'profile-1' })
    // Ordering matters: the reconcile dedupes against pending reindex jobs, so
    // enqueueing first is what stops it stacking a second one.
    const enqueueOrder = (enqueueEmbeddingReindexAll as jest.Mock).mock.invocationCallOrder[0]
    const reconcileOrder = mockedReconcile.mock.invocationCallOrder[0]
    expect(enqueueOrder).toBeLessThan(reconcileOrder)

    expect(summary.warnings.some((w) => w.includes('compact backup'))).toBe(true)
  })

  // A compact archive leaves the vocabulary out, so a Built-in default arrives unfitted (L102).
  describe('with the Built-in profile as the default', () => {
    const withMemories = (total: number, vocabulary: object | null = null) => {
      answering = {
        tfidfVocabularies: { findByProfileId: async () => vocabulary },
        memories: { countCorpusSince: async () => ({ total, createdSince: 0 }) },
      }
      ;(getDefaultEmbeddingProfile as jest.Mock).mockResolvedValue({ id: 'profile-1', provider: 'BUILTIN' })
      primeArchive({ backupFormat: 4, compact: true })
    }

    it('queues the fit of its vocabulary, before the reconcile, and no re-index of its own', async () => {
      withMemories(3)

      const { warnings } = await restore('/tmp/backup.zip', { mode })

      expect(enqueueEmbeddingReindexAll).not.toHaveBeenCalled()
      expect((enqueueEmbeddingRefit as jest.Mock).mock.calls).toEqual([[{ profileId: 'profile-1', triggerReindex: true }]])
      expect((enqueueEmbeddingRefit as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(mockedReconcile.mock.invocationCallOrder[0])
      expect(warnings.some((w) => w.includes('rebuilt rather than restored'))).toBe(true)
    })

    // Import as New Data keeps the instance's own default profile and its vocabulary.
    it('that has a vocabulary already, queues the re-index with it and no fit', async () => {
      withMemories(5000, { fittedAt: '2026-06-01T12:00:00.000Z' })

      const { warnings } = await restore('/tmp/backup.zip', { mode })

      expect(enqueueEmbeddingRefit).not.toHaveBeenCalled()
      expect((enqueueEmbeddingReindexAll as jest.Mock).mock.calls).toEqual([[{ profileId: 'profile-1' }]])
      expect(warnings.some((w) => w.includes('rebuilt rather than restored'))).toBe(true)
    })

    it('with no memories, queues nothing and does not say that search is being rebuilt', async () => {
      withMemories(0)

      const { warnings } = await restore('/tmp/backup.zip', { mode })

      expect(enqueueEmbeddingReindexAll).not.toHaveBeenCalled()
      expect(enqueueEmbeddingRefit).not.toHaveBeenCalled()
      expect(warnings.some((w) => w.includes('rebuilt rather than restored'))).toBe(false)
      expect(warnings.some((w) => w.includes('compact backup without memories'))).toBe(true)
    })
  })

  it('looks for chats with no search data once, after the embedding check', async () => {
    primeArchive({ backupFormat: 4, compact: true })

    await restore('/tmp/backup.zip', { mode })

    const renders = reconcileConversationRendering as jest.Mock
    expect(renders).toHaveBeenCalledTimes(1)
    expect(renders.mock.invocationCallOrder[0]).toBeGreaterThan(mockedReconcile.mock.invocationCallOrder[0])
  })

  it('says so plainly when a compact archive lands with no embedding profile', async () => {
    primeArchive({ backupFormat: 4, compact: true })
    ;(getDefaultEmbeddingProfile as jest.Mock).mockResolvedValue(null)

    const summary = await restore('/tmp/backup.zip', { mode })

    expect(enqueueEmbeddingReindexAll).not.toHaveBeenCalled()
    expect(summary.warnings.some((w) => w.includes('no default embedding profile'))).toBe(true)
  })
})

describe('restore — unknown mode (#662)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('refuses a mode it does not know before reading the archive or touching data', async () => {
    primeArchive({ backupFormat: 4 })
    const stale = 'merge' as unknown as RestoreOptions['mode']

    await expect(restore('/tmp/backup.zip', { mode: stale })).rejects.toThrow(/Unknown restore mode "merge"/)

    expect(mockedParseBackupZip).not.toHaveBeenCalled()
    expect(deleteUserData).not.toHaveBeenCalled()
    expect(mockedReconcile).not.toHaveBeenCalled()
  })
})
