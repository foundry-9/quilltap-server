/**
 * Restore for the three profile kinds (refactor 4.17 profile kernel, §5.12,
 * Phase 10): one loop, `restoreProfilesOfKind` in `lib/profiles/transfer.ts`,
 * run by `restore()` for each kind in turn.
 *
 * Written against the three restore loops before they became one, and pins
 * what each did then: a row is created under its archived id with its
 * archived timestamps, without owner, timestamps or key in the data; a row
 * whose write fails is named in a warning and the rest are restored; the
 * summary counts the rows written; connection profiles have the columns an
 * older archive predates seeded, the other kinds do not, and a connection row
 * that fails to seed is named and skipped. (The default flag in each mode is
 * pinned in `__tests__/unit/lib/backup/restore-field-fidelity.test.ts`'s
 * "restore of default profiles (#512)", the names in its "restore of profile
 * names", and the seeded columns' values in its 4.9, 4.12, 4.13 and 4.15
 * blocks.)
 */

jest.mock('@/lib/backup/restore/archive', () => ({
  parseBackupZip: jest.fn(),
  getFileFromExtractedBackup: jest.fn(),
  cleanupDir: jest.fn(),
}))
jest.mock('@/lib/backup/restore/delete-service', () => ({
  deleteUserData: jest.fn(),
}))
jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: { reloadAll: jest.fn() },
}))
jest.mock('@/lib/file-storage/library-file-writer', () => ({
  writeLibraryFileBytes: jest.fn(),
}))
jest.mock('@/lib/paths', () => ({
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-test-plugins'),
  getThemesDir: jest.fn(() => '/tmp/qt-test-themes'),
}))
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  isLLMLogsDegraded: jest.fn(() => true),
}))
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  isMountIndexDegraded: jest.fn(() => true),
  getRawMountIndexDatabase: jest.fn(() => null),
}))
jest.mock('@/lib/instance-settings/restore-rows', () => ({
  restoreInstanceSettingRows: jest.fn(async () => ({ written: 0, kept: 0, skippedState: 0, failed: [] })),
}))
jest.mock('@/lib/llm/connection-profile-legacy-fields', () => {
  const actual = jest.requireActual('@/lib/llm/connection-profile-legacy-fields')
  return { ...actual, seedLegacyConnectionProfileFields: jest.fn(actual.seedLegacyConnectionProfileFields) }
})

import { restore } from '@/lib/backup/restore/restore'
import { parseBackupZip } from '@/lib/backup/restore/archive'
import { getRepositories } from '@/lib/repositories/factory'
import { seedLegacyConnectionProfileFields } from '@/lib/llm/connection-profile-legacy-fields'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'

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

function primeArchive(overrides: Record<string, unknown>) {
  const data: Record<string, unknown> = { manifest: { backupFormat: 3 }, chats: [], memories: [], chatSettings: [] }
  for (const key of EMPTY_COLLECTIONS) data[key] = []
  jest.mocked(parseBackupZip).mockResolvedValue({
    data: { ...data, ...overrides } as never,
    extractDir: '/tmp/qt-test-extract',
    rootFolder: '',
  })
}

/** A repository whose every method not given is an auto-created `jest.fn` answering `[]`. */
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

const createMock = () =>
  jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => ({ ...data, id: opts?.id ?? 'generated' }))

function wireRepos() {
  const creates = { connection: createMock(), image: createMock(), embedding: createMock() }
  const userRepos = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === 'connections') return repoStub({ create: creates.connection, findAll: jest.fn().mockResolvedValue([]) })
      if (prop === 'imageProfiles') return repoStub({ create: creates.image })
      if (prop === 'embeddingProfiles') return repoStub({ create: creates.embedding })
      return repoStub()
    },
  })
  jest.mocked(getRepositories).mockReturnValue(plainRepositoryMocks(repoStub(), userRepos) as never)
  return creates
}

const ARCHIVED_AT = { createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-02T00:00:00.000Z' }

const archived = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  userId: 'old-user',
  name,
  provider: 'OPENAI',
  modelName: 'm',
  apiKeyId: 'archived-key',
  baseUrl: null,
  isDefault: false,
  tags: ['tag-1'],
  ...ARCHIVED_AT,
  ...extra,
})

/** What connection restore seeds from an archive older than these columns. */
const SEEDED_CONNECTION_COLUMNS = {
  supportsImageUpload: true,
  multiCharacterPrefill: null,
  fallbackProfileId: null,
  allowTierFallback: false,
  maxImagesPerRequest: 4,
  toolResultVerbatimTurns: 3,
  capability: null,
  modelClassSource: null,
}

const KINDS = [
  { kind: 'connection', noun: 'connection profile', bundleKey: 'connectionProfiles', seeded: SEEDED_CONNECTION_COLUMNS },
  { kind: 'image', noun: 'image profile', bundleKey: 'imageProfiles', seeded: {} },
  { kind: 'embedding', noun: 'embedding profile', bundleKey: 'embeddingProfiles', seeded: {} },
] as const

describe.each(KINDS)('restoring $kind profiles', (k) => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it.each(['replace', 'new-account'] as const)(
    'creates each row under its id and archived timestamps, without owner, timestamps or key (%s)',
    async (mode) => {
      const creates = wireRepos()
      primeArchive({ [k.bundleKey]: [archived('11111111-1111-4111-8111-111111111111', 'Daguerre')] })

      const summary = await restore('/tmp/backup.zip', { mode })

      // In new-account mode the ids are remapped before any row is written.
      const [[data, options]] = creates[k.kind].mock.calls
      const id = options?.id as string
      expect(options).toEqual({ id, ...ARCHIVED_AT })
      expect(data).toEqual({
        id,
        name: 'Daguerre',
        provider: 'OPENAI',
        modelName: 'm',
        apiKeyId: null,
        baseUrl: null,
        isDefault: false,
        tags: ['tag-1'],
        ...k.seeded,
      })
      expect(summary.profiles[k.kind]).toBe(1)
    },
  )

  it('leaves out timestamps the archive lacks, so the repository stamps them', async () => {
    const creates = wireRepos()
    primeArchive({ [k.bundleKey]: [archived('11111111-1111-4111-8111-111111111111', 'Daguerre', { createdAt: undefined, updatedAt: 7 })] })

    await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(creates[k.kind].mock.calls[0][1]).toEqual({ id: '11111111-1111-4111-8111-111111111111' })
  })

  it('names a row whose write fails, restores the rest and counts only what was written', async () => {
    const creates = wireRepos()
    creates[k.kind].mockImplementationOnce(async () => {
      throw new Error('disk full')
    })
    primeArchive({
      [k.bundleKey]: [
        archived('11111111-1111-4111-8111-111111111111', 'Daguerre'),
        archived('22222222-2222-4222-8222-222222222222', 'Niépce'),
      ],
    })

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(summary.warnings).toContain(`Failed to restore ${k.noun} "Daguerre": disk full`)
    expect(creates[k.kind].mock.calls.map(([data]) => data.name)).toEqual(['Daguerre', 'Niépce'])
    expect(summary.profiles[k.kind]).toBe(1)
  })
})

describe('restoring connection profiles: the legacy-field seeding', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('names a row that fails to seed and restores the rest', async () => {
    jest.mocked(seedLegacyConnectionProfileFields).mockImplementationOnce(() => {
      throw new Error('junk in the provider column')
    })
    const creates = wireRepos()
    primeArchive({
      connectionProfiles: [
        archived('11111111-1111-4111-8111-111111111111', 'Hand Edited'),
        archived('22222222-2222-4222-8222-222222222222', 'Perfectly Fine'),
      ],
    })

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(summary.warnings).toContain('Failed to restore connection profile "Hand Edited": junk in the provider column')
    expect(creates.connection.mock.calls.map(([data]) => data.name)).toEqual(['Perfectly Fine'])
    expect(summary.profiles.connection).toBe(1)
  })

  it('keeps a column the archive carries', async () => {
    const creates = wireRepos()
    primeArchive({
      // Before 4.16 a stored prefill is the old default, and is cleared (`lib/backup/row-repairs.ts`).
      manifest: { backupFormat: 5, appVersion: '4.16.0' },
      connectionProfiles: [archived('11111111-1111-4111-8111-111111111111', 'Daguerre', { supportsImageUpload: false, multiCharacterPrefill: true })],
    })

    await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(creates.connection.mock.calls[0][0]).toMatchObject({ supportsImageUpload: false, multiCharacterPrefill: true })
  })
})
