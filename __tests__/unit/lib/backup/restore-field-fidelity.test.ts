/**
 * Field-fidelity guard for backup restore.
 *
 * Backup/restore is schema-driven: `ensureCollection` derives a table's JSON /
 * array / boolean columns straight from its Zod schema, and restore re-inserts
 * entities by spreading whatever the archive held. That means a field added to
 * a Zod schema rides along for free — but it also means a stray destructure in
 * `restore()` can silently drop a column with nothing to catch it.
 *
 * These tests pin the data-model additions of the 4.8 and 4.9 cycles
 * end-to-end, and assert the id-preservation contract that keeps cross-entity
 * references (notably the Commonplace Book's `relatedMemoryIds` graph) intact.
 *
 * They also pin the two connection-profile columns whose SQLite DEFAULT is the
 * WRONG answer for an archive that predates them — a column absent from the
 * archive is absent from the INSERT, so the table default silently decides a
 * setting the user never chose. Riding along for free only works for a field
 * the archive actually carries.
 */

import { restore } from '@/lib/backup/restore/restore';
import { parseBackupZip, getFileFromExtractedBackup } from '@/lib/backup/restore/archive';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { getRepositories } from '@/lib/repositories/factory';
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache';
import { insertTranscriptOver } from '../../../helpers/insert-transcript';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';
import { ChatMetadataBaseSchema } from '@/lib/schemas/chat.types';
import { assembleInstanceSettings } from '@/lib/instance-settings/preference-rows';

/**
 * These field checks run under `replace`, the mode that keeps the archive's
 * own ids (the id-preservation assertions below depend on that). Its wipe,
 * `deleteUserData`, is mocked, so each test starts from the mocked
 * repositories alone. The new-account path is covered where ids are remapped
 * (the default-profile tests at the end, and restore-embedding-reconcile).
 */
const MODE = 'replace' as const;

/** The instance-setting rows the restore wrote, in one call. */
function restoredSettingRows(): Array<{ key: string; value: string }> {
  expect(mockRestoreInstanceSettingRows).toHaveBeenCalledTimes(1)
  return mockRestoreInstanceSettingRows.mock.calls[0][0]
}

/** The preferences the restore wrote, as `getInstanceSettings()` will read them. */
function restoredPreferences(): Record<string, unknown> {
  return assembleInstanceSettings(restoredSettingRows())
}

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

jest.mock('@/lib/file-storage/library-file-writer', () => ({
  writeLibraryFileBytes: jest.fn(),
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

// The instance settings' write (the archived chat_settings row arrives as
// preference keys since the 4.17 fold): captured, and read back through the
// reader's own assembly of stored rows.
const mockRestoreInstanceSettingRows = jest.fn(async (rows: Array<{ key: string; value: string }>) => ({
  written: rows.length,
  kept: 0,
  failed: [],
}))
jest.mock('@/lib/instance-settings/restore-rows', () => ({
  restoreInstanceSettingRows: (...args: [Array<{ key: string; value: string }>]) => mockRestoreInstanceSettingRows(...args),
}))

jest.mock('@/lib/profiles/names', () => ({
  normalizeProfileName: jest.fn((n: string) => n),
  makeUniqueProfileName: jest.fn((n: string) => n),
}))

const mockedParseBackupZip = parseBackupZip as jest.MockedFunction<typeof parseBackupZip>
const mockedGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>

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

function makeBackupData(overrides: Record<string, unknown>) {
  const base: Record<string, unknown> = { manifest: { backupFormat: 3 }, chats: [], memories: [], chatSettings: [] }
  for (const key of EMPTY_COLLECTIONS) base[key] = []
  return { ...base, ...overrides }
}

/** Every column added to chats/chat_messages/chat_settings/memories in 4.8, plus later chat columns. */
const NEW_CHAT_FIELDS = {
  answerConfirmationOverride: 'ON',
  // 4.16: the chat's own web search provider (#433)
  webSearchProviderName: 'BRAVE',
  commonplaceRecallHistory: { turns: [['mem-1']] },
  timelineMode: 'narrative',
  turnSkippingEnabled: true,
}

/**
 * The fold passes' cursors: carried on the archived chat under their pre-4.10
 * column names, restored into `memory_extraction_cursors` (memory refactor
 * Phase D), never onto the chat row.
 */
const BUNDLED_CURSOR_FIELDS = {
  otherExtractionWatermarkMessageId: 'msg-1',
  episodeExtractionWatermarkMessageId: 'msg-1',
  turnExtractionWatermarkMessageId: 'msg-1',
}

const NEW_MESSAGE_FIELDS = {
  confirmed: true,
  confirmationChecked: true,
  confirmationRevised: false,
  confirmationNotes: 'checked against the ledger',
  confirmationOriginalContent: 'the original phrasing',
  pascalMeta: { toolName: 'dice', outcome: 'success', roll: 17 },
}

const NEW_MEMORY_FIELDS = {
  occurredAt: '2026-07-21T10:00:00.000Z',
  narrativeTime: 'the second evening',
  entities: ['Lorian', 'the conservatory'],
  kind: 'episodic',
  tier: 'cold',
  supersededById: 'mem-digest',
  consolidatedFrom: ['mem-a', 'mem-b'],
  consolidatedAt: '2026-10-01T00:00:00.000Z',
}

const NEW_CHAT_SETTINGS_FIELDS = {
  customTools: false,
  answerConfirmationSettings: { enabled: true },
}

/** Columns added to connection_profiles in 4.9. */
const NEW_CONNECTION_PROFILE_FIELDS = {
  multiCharacterPrefill: false,
  fallbackProfileId: 'profile-2',
  allowTierFallback: true,
  // 5.0: capability and where the class came from.
  capability: 'flagship',
  modelClassSource: 'chosen',
}

/** The 4.9 `chats.equippedOutfit` slot bag, with the hair slot added this cycle. */
const NEW_EQUIPPED_OUTFIT = {
  'char-1': { top: ['item-1'], bottom: [], footwear: [], accessories: [], hair: ['item-hair'] },
}

/**
 * The 4.9/4.10 additions that ride *inside* an existing column rather than
 * arriving as one of their own — a widened enum domain and three JSON bags.
 *
 * These are the additions most likely to be lost quietly. A new column at
 * least announces itself with a migration; a new key inside a JSON column is
 * invisible to every schema check, and a widened enum only fails at the moment
 * some restored row happens to carry the new value.
 */

/**
 * `chats.conciergeOverride` grew a fourth state in 4.9, was superseded by
 * `conciergeMode` in 4.10, and its column was dropped in 4.10 too. Old
 * archives still carry it.
 */
const WIDENED_CONCIERGE_OVERRIDE = 'UNCENSORED'

/** `chat_settings.cheapLLMSettings` (a JSON column) grew `allowCheapFallback` in 4.10. */
const NEW_CHEAP_LLM_SETTINGS = {
  strategy: 'PROVIDER_CHEAPEST',
  fallbackToLocal: true,
  allowCheapFallback: true,
}

/** `image_profiles.parameters` (an open JSON bag) gained the reserved `loras` key in 4.9. */
const NEW_IMAGE_PROFILE_PARAMETERS = {
  size: '1024x1024',
  loras: [{ source: 'author/some-lora', scale: 0.8, triggerPhrase: 'in the style of', label: 'Some LoRA' }],
}

/** `instance_settings.memoryRecall` (a JSON value) gained `perTurnConversationSummaries` in 4.9. */
const NEW_MEMORY_RECALL_SETTING = JSON.stringify({
  scopePolicy: 'down-weight',
  expandRelated: false,
  perTurnConversationSummaries: true,
})

/**
 * A repo stand-in whose every accessed method is an auto-created jest.fn.
 * `restore()` touches a long tail of repositories we don't care about here;
 * this keeps the test focused on the four that carry the new columns.
 */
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

function buildRepoMocks() {
  const chatsCreate = jest.fn().mockImplementation((data: Record<string, unknown>, opts?: { id?: string }) =>
    Promise.resolve({ ...data, id: opts?.id ?? 'generated-chat-id' })
  )
  const insertTranscript = insertTranscriptOver(undefined, { validate: false })
  const findExistingIds = jest.fn().mockImplementation((ids: string[]) => Promise.resolve(new Set(ids)))
  const memoriesCreate = jest.fn().mockImplementation((data: Record<string, unknown>, opts?: { id?: string }) =>
    Promise.resolve({ ...data, id: opts?.id ?? 'generated-memory-id' })
  )
  const setCursor = jest.fn().mockResolvedValue(undefined)
  const tfidfCreate = jest.fn().mockResolvedValue({})
  const connectionsCreate = jest.fn().mockImplementation((data: Record<string, unknown>, opts?: { id?: string }) =>
    Promise.resolve({ ...data, id: opts?.id ?? 'generated-profile-id' })
  )
  const filesCreate = jest.fn().mockImplementation((data: Record<string, unknown>, opts?: { id?: string }) =>
    Promise.resolve({ ...data, id: opts?.id ?? 'generated-file-id' })
  )
  const imageProfilesCreate = jest.fn().mockImplementation((data: Record<string, unknown>, opts?: { id?: string }) =>
    Promise.resolve({ ...data, id: opts?.id ?? 'generated-image-profile-id' })
  )
  const embeddingProfilesCreate = jest.fn().mockImplementation((data: Record<string, unknown>, opts?: { id?: string }) =>
    Promise.resolve({ ...data, id: opts?.id ?? 'generated-embedding-profile-id' })
  )

  const userRepos = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === 'chats')
        return repoStub({ create: chatsCreate, insertTranscript, findExistingIds })
      if (prop === 'connections') return repoStub({ create: connectionsCreate, findAll: jest.fn().mockResolvedValue([]) })
      if (prop === 'imageProfiles') return repoStub({ create: imageProfilesCreate })
      if (prop === 'embeddingProfiles') return repoStub({ create: embeddingProfilesCreate })
      if (prop === 'files') return repoStub({ create: filesCreate })
      return repoStub()
    },
  })

  const globalRepos = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === 'memoryExtractionCursors') return repoStub({ setCursor })
      if (prop === 'tfidfVocabularies') return repoStub({ create: tfidfCreate })
      // Memories restore through the global repository, owner checked by a raw
      // character read (bug 185: the user-scoped read goes through the vault
      // overlay, which throws for a vault not yet restored).
      if (prop === 'memories') return repoStub({ create: memoriesCreate })
      if (prop === 'characters')
        return repoStub({ findByIdRaw: jest.fn(async (id: string) => ({ id, userId: 'user-1' })) })
      return repoStub()
    },
  })

  mockedGetRepositories.mockReturnValue(plainRepositoryMocks(globalRepos, userRepos) as never)

  return {
    chatsCreate,
    insertTranscript,
    memoriesCreate,
    setCursor,
    tfidfCreate,
    connectionsCreate,
    imageProfilesCreate,
    embeddingProfilesCreate,
    filesCreate,
  }
}

function primeArchive(data: Record<string, unknown>) {
  mockedParseBackupZip.mockResolvedValue({
    data: data as never,
    extractDir: '/tmp/qt-test-extract',
    rootFolder: '',
  })
}

/** The timestamps the fixtures below were archived with. */
const ARCHIVED_AT = { createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z' }

// Plugin on/off choices go through their one writer and are applied by one
// reload (#609).
const mockPersistPluginEnablement = jest.fn(async (_name: string, _enabled: boolean) => undefined)
jest.mock('@/lib/plugins/enablement', () => ({
  persistPluginEnablement: (name: string, enabled: boolean) => mockPersistPluginEnablement(name, enabled),
}))
const mockReloadPlugins = jest.fn(async () => ({
  kind: 'loaded' as const,
  unreadFolders: [],
  stats: { total: 0, enabled: 0, disabled: 0, errors: 0 },
  warnings: [],
  errors: [],
}))
jest.mock('@/lib/plugins/loader', () => ({
  reloadPlugins: () => mockReloadPlugins(),
}))

describe('restore field fidelity — 4.9 data-model additions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  function profileArchive(profile: Record<string, unknown>) {
    primeArchive(
      makeBackupData({
        connectionProfiles: [
          {
            id: 'profile-1',
            userId: 'old-user',
            name: 'A Profile',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            ...profile,
          },
        ],
      })
    )
  }

  it('carries every new connection_profiles column through restore', async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive({ provider: 'OPENAI', supportsImageUpload: true, ...NEW_CONNECTION_PROFILE_FIELDS })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate).toHaveBeenCalledTimes(1)
    expect(connectionsCreate.mock.calls[0][0]).toMatchObject(NEW_CONNECTION_PROFILE_FIELDS)
    expect(connectionsCreate.mock.calls[0][1]).toEqual({ id: 'profile-1', ...ARCHIVED_AT })
  })

  it('restores an archive older than multiCharacterPrefill as "never chosen", not as the table default', async () => {
    const { connectionsCreate } = buildRepoMocks()
    // A pre-4.9 archive has no multiCharacterPrefill key at all. Left absent,
    // the INSERT omits the column and SQLite's DEFAULT 1 turns the [Name]
    // prefill ON — which is precisely what Anthropic 4.6+ rejects outright,
    // and what add-profile-multi-character-prefill-field-v1 exists to avoid on
    // the upgrade path. An explicit null keeps it "never chosen" so
    // profileUsesNamePrefill() resolves the provider default.
    profileArchive({ provider: 'ANTHROPIC', supportsImageUpload: true })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate).toHaveBeenCalledTimes(1)
    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('multiCharacterPrefill', null)
  })

  it('restores an archive older than the fallback columns with no understudy named', async () => {
    const { connectionsCreate } = buildRepoMocks()
    // Unlike multiCharacterPrefill, the table DEFAULTs here (NULL / 0) *are*
    // the neutral answer — a pre-4.10 profile simply had no understudy. Pinned
    // explicitly so a later change to either DEFAULT can't quietly hand a
    // restored profile a fallback its owner never configured.
    profileArchive({ provider: 'OPENAI', supportsImageUpload: true })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate).toHaveBeenCalledTimes(1)
    expect(connectionsCreate.mock.calls[0][0]).toMatchObject({
      fallbackProfileId: null,
      allowTierFallback: false,
    })
  })

  it('refuses a self-referential understudy from a hand-edited archive', async () => {
    const { connectionsCreate } = buildRepoMocks()
    // fallbackProfileId is the first restore-path column holding a *reference*.
    // A profile that understudies itself is one attempt wearing two names, and
    // config validation refuses it on the way in; an archive is data, not a
    // contract, so it gets refused on the way back too.
    profileArchive({ provider: 'OPENAI', fallbackProfileId: 'profile-1' })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate).toHaveBeenCalledTimes(1)
    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('fallbackProfileId', null)
  })

  it('seeds supportsImageUpload from the provider map for an archive older than the flag', async () => {
    const { connectionsCreate } = buildRepoMocks()
    // Pre-4.3 archives predate the per-profile flag. `supportsImageUpload`
    // defaults to 0, so restoring one silently stripped image upload from
    // every profile that had it — while a .qtap import of the same data seeded
    // it from the historic provider map. The two paths now agree.
    profileArchive({ provider: 'ANTHROPIC' })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('supportsImageUpload', true)
  })

  it('leaves supportsImageUpload alone for a provider that never had the capability', async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive({ provider: 'OLLAMA' })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('supportsImageUpload', false)
  })

  it('carries the hair wardrobe slot in chats.equippedOutfit through restore', async () => {
    const { chatsCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'old-user',
            title: 'A Conversation',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            participants: [],
            tags: [],
            equippedOutfit: NEW_EQUIPPED_OUTFIT,
            messages: [],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(chatsCreate.mock.calls[0][0]).toMatchObject({ equippedOutfit: NEW_EQUIPPED_OUTFIT })
  })

  it("derives conciergeMode from a legacy conciergeOverride ('UNCENSORED') before the schema strips it", async () => {
    const { chatsCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'old-user',
            title: 'A Spicy Conversation',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            participants: [],
            tags: [],
            conciergeOverride: WIDENED_CONCIERGE_OVERRIDE,
            messages: [],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    // The operator's ruling is a *value* the dropped column carried: the
    // restore must turn it into conciergeMode before the row reaches the
    // repository, whose schema no longer knows conciergeOverride.
    const payload = chatsCreate.mock.calls[0][0]
    expect(payload).toMatchObject({
      conciergeMode: 'unmoderated',
      conciergeModeSetBy: 'operator',
      conciergeModeReason: 'migration',
    })
    const stored = ChatMetadataBaseSchema
      .pick({ conciergeMode: true, conciergeModeSetBy: true, conciergeModeReason: true })
      .parse(payload) as Record<string, unknown>
    expect(stored.conciergeMode).toBe('unmoderated')
    // The schema no longer declares the legacy field, so it would be stripped.
    expect('conciergeOverride' in ChatMetadataBaseSchema.shape).toBe(false)
  })

  it('translates pre-4.10 Concierge settings into conciergeSettings through restore', async () => {
    buildRepoMocks()
    primeArchive(
      makeBackupData({
        chatSettings: [
          {
            id: 'settings-1',
            userId: 'old-user',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            dangerousContentSettings: {
              mode: 'AUTO_ROUTE',
              threshold: 0.6,
              uncensoredTextProfileId: '11111111-1111-4111-8111-111111111111',
              displayMode: 'BLUR',
            },
            uncensoredImageDescriptionProfileId: '33333333-3333-4333-8333-333333333333',
            cheapLLMSettings: { ...NEW_CHEAP_LLM_SETTINGS, imagePromptProfileId: '44444444-4444-4444-8444-444444444444' },
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(restoredPreferences()).toMatchObject({
      conciergeSettings: {
        enabled: true,
        uncensoredTextProfileId: '11111111-1111-4111-8111-111111111111',
        uncensoredVisionProfileId: '33333333-3333-4333-8333-333333333333',
        imagePromptProfileId: '44444444-4444-4444-8444-444444444444',
        display: { mode: 'BLUR' },
        preScreen: { enabled: true, threshold: 0.6, summaryClassification: true },
      },
    })
  })

  it('leaves a 4.10 archive\'s conciergeSettings exactly as stored', async () => {
    buildRepoMocks()
    const conciergeSettings = { enabled: false, autoSwitchAfterRefusals: 0 }
    primeArchive(
      makeBackupData({
        chatSettings: [
          {
            id: 'settings-1',
            userId: 'old-user',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            conciergeSettings,
            dangerousContentSettings: { mode: 'AUTO_ROUTE' },
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(restoredPreferences().conciergeSettings).toMatchObject(conciergeSettings)
  })

  it('carries the cheap-LLM fallback opt-in inside cheapLLMSettings through restore', async () => {
    buildRepoMocks()
    primeArchive(
      makeBackupData({
        chatSettings: [
          {
            id: 'settings-1',
            userId: 'old-user',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            cheapLLMSettings: NEW_CHEAP_LLM_SETTINGS,
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    // `allowCheapFallback` defaults to false, so losing it in transit reads as
    // the user having declined an automatic stand-in they actually opted into.
    expect(restoredPreferences()).toMatchObject({
      cheapLLMSettings: NEW_CHEAP_LLM_SETTINGS,
    })
  })

  it("carries an image profile's LoRA adapters through restore", async () => {
    const { imageProfilesCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        imageProfiles: [
          {
            id: 'image-profile-1',
            userId: 'old-user',
            name: 'An Image Profile',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            parameters: NEW_IMAGE_PROFILE_PARAMETERS,
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    // `parameters` is an open bag: nothing downstream validates its shape, so
    // nothing downstream would notice the reserved `loras` key going missing.
    expect(imageProfilesCreate).toHaveBeenCalledTimes(1)
    expect(imageProfilesCreate.mock.calls[0][0]).toMatchObject({
      parameters: NEW_IMAGE_PROFILE_PARAMETERS,
    })
    expect(imageProfilesCreate.mock.calls[0][1]).toEqual({ id: 'image-profile-1', ...ARCHIVED_AT })
  })

  it('carries the per-turn conversation-summaries recall knob through restore', async () => {
    buildRepoMocks()
    primeArchive(
      makeBackupData({
        instanceSettings: [{ key: 'memoryRecall', value: NEW_MEMORY_RECALL_SETTING }],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    // instance_settings rows travel as opaque strings — the guard is that the
    // row is written at all, and written verbatim.
    expect(restoredSettingRows()).toContainEqual({ key: 'memoryRecall', value: NEW_MEMORY_RECALL_SETTING })
  })
})

describe('restore field fidelity — 4.8 data-model additions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('carries every new chats and chat_messages column through restore', async () => {
    const { chatsCreate, insertTranscript, setCursor } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'old-user',
            title: 'A Conversation',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            participants: [],
            tags: [],
            ...NEW_CHAT_FIELDS,
            ...BUNDLED_CURSOR_FIELDS,
            messages: [
              { id: 'msg-1', type: 'message', role: 'assistant', content: 'hello', ...NEW_MESSAGE_FIELDS },
            ],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(chatsCreate).toHaveBeenCalledTimes(1)
    expect(chatsCreate.mock.calls[0][0]).toMatchObject(NEW_CHAT_FIELDS)
    // The chat id must survive so messages/memories keep pointing at it.
    expect(chatsCreate.mock.calls[0][1]).toEqual({ id: 'chat-1', ...ARCHIVED_AT })
    // The bundled cursors leave the chat row and land in their own table.
    expect(chatsCreate.mock.calls[0][0]).not.toHaveProperty('otherExtractionWatermarkMessageId')
    expect(chatsCreate.mock.calls[0][0]).not.toHaveProperty('episodeExtractionWatermarkMessageId')
    expect(chatsCreate.mock.calls[0][0]).not.toHaveProperty('turnExtractionWatermarkMessageId')
    expect(setCursor).toHaveBeenCalledWith('chat-1', 'other-fold', 'msg-1')
    expect(setCursor).toHaveBeenCalledWith('chat-1', 'episode-fold', 'msg-1')
    expect(setCursor).toHaveBeenCalledWith('chat-1', 'turn', 'msg-1')

    expect(insertTranscript).toHaveBeenCalledTimes(1)
    expect(insertTranscript.mock.calls[0][1][0]).toMatchObject(NEW_MESSAGE_FIELDS)
  })

  it('asks for the archive\'s dates, so a restore does not date every chat to itself', async () => {
    // `lastMessageAt` is what every list sorts and displays by: a transcript
    // replayed as live talk would put an entire history in one flat heap at
    // the top. The door works the date out from the lines
    // (`transcript-replay.integration.test.ts`).
    const { insertTranscript } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'user-1',
            title: 'A conversation from last spring',
            participants: [],
            tags: [],
            messages: [{ id: 'msg-1', type: 'message', role: 'assistant', content: 'hello' }],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(insertTranscript.mock.calls[0]).toMatchObject(['chat-1', [{ id: 'msg-1' }], { dates: { kind: 'archive' } }])
  })

  it('keeps the archived createdAt / updatedAt of chats and memories instead of the restore time (#454)', async () => {
    const { chatsCreate, insertTranscript, memoriesCreate } = buildRepoMocks()
    const chatTimes = { createdAt: '2026-03-01T08:00:00.000Z', updatedAt: '2026-03-09T21:30:00.000Z' }
    const memoryTimes = { createdAt: '2026-03-02T03:11:47.000Z', updatedAt: '2026-03-04T12:00:00.000Z' }
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'old-user',
            title: 'An old conversation',
            ...chatTimes,
            participants: [],
            tags: [],
            messages: [{ id: 'msg-1', type: 'message', role: 'assistant', content: 'hello' }],
          },
        ],
        memories: [
          { id: 'mem-1', characterId: 'char-1', content: 'Old.', ...memoryTimes, tags: [], keywords: [], relatedMemoryIds: [] },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(chatsCreate.mock.calls[0][1]).toEqual({ id: 'chat-1', ...chatTimes })
    expect(insertTranscript.mock.calls[0][2]).toMatchObject({ dates: { kind: 'archive', updatedAt: chatTimes.updatedAt } })
    expect(memoriesCreate.mock.calls[0][1]).toEqual({ id: 'mem-1', ...memoryTimes })
  })

  it('carries every new memories column through restore', async () => {
    const { memoriesCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        memories: [
          {
            id: 'mem-1',
            characterId: 'char-1',
            content: 'They met in the conservatory.',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            tags: [],
            keywords: [],
            relatedMemoryIds: [],
            ...NEW_MEMORY_FIELDS,
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(memoriesCreate).toHaveBeenCalledTimes(1)
    expect(memoriesCreate.mock.calls[0][0]).toMatchObject(NEW_MEMORY_FIELDS)
  })

  it('carries every new chat_settings column through restore', async () => {
    buildRepoMocks()
    primeArchive(
      makeBackupData({
        chatSettings: [
          {
            id: 'settings-1',
            userId: 'old-user',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            ...NEW_CHAT_SETTINGS_FIELDS,
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

        expect(restoredPreferences()).toMatchObject(NEW_CHAT_SETTINGS_FIELDS)
  })

  it('preserves memory ids so relatedMemoryIds edges still resolve after restore', async () => {
    const { memoriesCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        memories: [
          {
            id: 'mem-1',
            characterId: 'char-1',
            content: 'First.',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            tags: [],
            keywords: [],
            relatedMemoryIds: ['mem-2'],
          },
          {
            id: 'mem-2',
            characterId: 'char-1',
            content: 'Second.',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            tags: [],
            keywords: [],
            relatedMemoryIds: ['mem-1'],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(memoriesCreate).toHaveBeenCalledTimes(2)
    // Each memory must be re-inserted under its backed-up id; otherwise the
    // relatedMemoryIds above dangle and the memory graph is lost on restore.
    expect(memoriesCreate.mock.calls[0][1]).toEqual({ id: 'mem-1', ...ARCHIVED_AT })
    expect(memoriesCreate.mock.calls[1][1]).toEqual({ id: 'mem-2', ...ARCHIVED_AT })
  })

  it('restores a CONSOLIDATED digest and its cold members under their own ids, links intact', async () => {
    const { memoriesCreate } = buildRepoMocks()
    const base = {
      characterId: 'char-1',
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
      tags: [],
      keywords: [],
      relatedMemoryIds: [],
    }
    primeArchive(
      makeBackupData({
        memories: [
          { ...base, id: 'mem-digest', content: 'Digest.', source: 'CONSOLIDATED', tier: 'hot', consolidatedFrom: ['mem-a'] },
          { ...base, id: 'mem-a', content: 'Member.', source: 'AUTO', tier: 'cold', supersededById: 'mem-digest' },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(memoriesCreate).toHaveBeenCalledTimes(2)
    expect(memoriesCreate.mock.calls[0][0]).toMatchObject({ source: 'CONSOLIDATED', consolidatedFrom: ['mem-a'] })
    expect(memoriesCreate.mock.calls[1][0]).toMatchObject({ tier: 'cold', supersededById: 'mem-digest' })
    expect(memoriesCreate.mock.calls[1][1]).toEqual({ id: 'mem-a', ...ARCHIVED_AT })
  })

  it('restores a pre-tier backup memory without inventing tier fields (repository defaults to hot)', async () => {
    const { memoriesCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        memories: [
          {
            id: 'mem-old',
            characterId: 'char-1',
            content: 'Old.',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            tags: [],
            keywords: [],
            relatedMemoryIds: [],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    const data = memoriesCreate.mock.calls[0][0] as Record<string, unknown>
    expect(data.tier).toBeUndefined()
    expect(data.supersededById).toBeUndefined()
  })

  it('decodes an index-keyed embedding from a pre-fix backup (bug 181)', async () => {
    const { memoriesCreate } = buildRepoMocks()
    // Backups written before the fix serialised a Float32Array embedding with
    // JSON.stringify, which yields an index-keyed object. MemorySchema refuses
    // that shape, so without the decode every embedded memory was skipped.
    primeArchive(
      makeBackupData({
        memories: [
          {
            id: 'mem-1',
            characterId: 'char-1',
            content: 'Embedded.',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            tags: [],
            keywords: [],
            relatedMemoryIds: [],
            embedding: { '0': 0.25, '1': -0.5 },
          },
        ],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: MODE })

    expect(memoriesCreate).toHaveBeenCalledTimes(1)
    expect(memoriesCreate.mock.calls[0][0].embedding).toEqual([0.25, -0.5])
    expect(summary.memories).toBe(1)
  })

  it('adopts the legacy vector-entries vector for a memory that arrived without one, and keeps its own otherwise', async () => {
    const { memoriesCreate } = buildRepoMocks()
    const { memoryIndex } = jest.requireMock('@/lib/memory/index-store') as { memoryIndex: { reloadAll: jest.Mock } }
    memoryIndex.reloadAll.mockClear()
    const row = (id: string, embedding: number[] | null) => ({
      id,
      characterId: 'char-1',
      content: id,
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
      tags: [],
      keywords: [],
      relatedMemoryIds: [],
      embedding,
    })
    const legacy = (id: string, embedding: number[]) => ({
      id,
      characterId: 'char-1',
      embedding,
      createdAt: '2026-07-01T00:00:00.000Z',
    })
    // A pre-Phase-B archive: the mirror rides beside the rows.
    primeArchive(
      makeBackupData({
        memories: [row('mem-bare', null), row('mem-own', [0.5, 0.5]), row('mem-no-mirror', null)],
        vectorEntries: [legacy('mem-bare', [0.1, 0.9]), legacy('mem-own', [0.9, 0.1]), legacy('mem-orphan', [1, 0])],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: MODE })

    const byId = new Map(memoriesCreate.mock.calls.map((c) => [(c[1] as { id: string }).id, c[0] as Record<string, unknown>]))
    expect(byId.get('mem-bare')!.embedding).toEqual([0.1, 0.9])
    expect(byId.get('mem-own')!.embedding).toEqual([0.5, 0.5])
    expect(byId.get('mem-no-mirror')!.embedding ?? null).toBeNull()
    // The orphan mirror entry creates nothing.
    expect(memoriesCreate).toHaveBeenCalledTimes(3)
    expect(summary.memories).toBe(3)
    expect(summary.legacyVectorsAdopted).toBe(1)
    // The cache is dropped once the rows are in, so the next search reads them.
    expect(memoryIndex.reloadAll).toHaveBeenCalledTimes(1)
  })

  it('counts restored memories from the rows written, not the archive', async () => {
    const { memoriesCreate } = buildRepoMocks()
    memoriesCreate
      .mockRejectedValueOnce(new Error('invalid_union'))
      .mockImplementation((data: Record<string, unknown>, opts?: { id?: string }) =>
        Promise.resolve({ ...data, id: opts?.id ?? 'generated-memory-id' })
      )
    const row = (id: string) => ({
      id,
      characterId: 'char-1',
      content: id,
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
      tags: [],
      keywords: [],
      relatedMemoryIds: [],
    })
    primeArchive(makeBackupData({ memories: [row('mem-1'), row('mem-2')] }))

    const summary = await restore('/tmp/backup.zip', { mode: MODE })

    expect(memoriesCreate).toHaveBeenCalledTimes(2)
    expect(summary.memories).toBe(1)
    expect(summary.warnings.some((w: string) => w.startsWith('Failed to restore memory'))).toBe(true)
  })
})

describe('restore field fidelity — 4.10 data-model additions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  /** Columns added to chats in 4.10, as a 4.10 archive carries them. */
  const NEW_410_CHAT_FIELDS = {
    conciergeMode: 'locked',
    conciergeModeSetBy: 'operator',
    conciergeModeReason: 'manual',
    scenarioSource: { mountPointId: 'store-1', path: 'Scenarios/tea.md', bodySha256: 'a'.repeat(64) },
    scenarioNotes: 'It is raining.',
    cycleOrderParticipantIds: JSON.stringify(['seat-b', 'seat-a']),
  }

  const NEW_410_MESSAGE_FIELDS = {
    routeTrail: [
      { profileId: 'profile-1', profileName: 'Primary', provider: 'ANTHROPIC', modelName: 'm', via: 'primary', outcome: 'failed', trigger: 'timeout' },
      { profileId: 'profile-2', profileName: 'Understudy', provider: 'OPENAI', modelName: 'n', via: 'fallback', outcome: 'answered' },
    ],
  }

  const NEW_410_CHAT_SETTINGS_FIELDS = {
    impersonationVoiceMode: 'ask',
    wardrobeImageSettings: { imageProfileId: '7a7a7a7a-0000-4000-8000-00000000007a', generateFromTools: true },
    // 4.14: dynamic backgrounds ride with the rest of the row (no ids, no ID_FIELDS entry)
    dynamicBackgrounds: { enabled: true, allowUncensored: true, refreshMinutes: 7 },
  }

  it('carries every new 4.10 chats and chat_messages column through restore', async () => {
    const { chatsCreate, insertTranscript } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'old-user',
            title: 'A Conversation',
            participants: [],
            tags: [],
            ...NEW_410_CHAT_FIELDS,
            messages: [{ id: 'msg-1', type: 'message', role: 'assistant', content: 'hello', ...NEW_410_MESSAGE_FIELDS }],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    // A 4.10 archive's Concierge state is restored as stored, not re-derived.
    expect(chatsCreate.mock.calls[0][0]).toMatchObject(NEW_410_CHAT_FIELDS)
    expect(insertTranscript.mock.calls[0][1][0]).toMatchObject(NEW_410_MESSAGE_FIELDS)
  })

  it("carries a memory's supersededAt (cold-retention clock) through restore", async () => {
    const { memoriesCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        memories: [
          {
            id: 'mem-1',
            characterId: 'char-1',
            content: 'Superseded.',
            tags: [],
            keywords: [],
            relatedMemoryIds: [],
            tier: 'cold',
            supersededById: 'mem-digest',
            supersededAt: '2026-10-02T00:00:00.000Z',
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(memoriesCreate.mock.calls[0][0]).toMatchObject({ supersededAt: '2026-10-02T00:00:00.000Z' })
  })

  it('carries every new 4.10 chat_settings column through restore', async () => {
    buildRepoMocks()
    primeArchive(
      makeBackupData({
        chatSettings: [{ id: 'settings-1', userId: 'old-user', ...NEW_410_CHAT_SETTINGS_FIELDS }],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(restoredPreferences()).toMatchObject(NEW_410_CHAT_SETTINGS_FIELDS)
  })

  it("carries a TF-IDF vocabulary's textShapeVersion through restore", async () => {
    const { tfidfCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        tfidfVocabularies: [{ id: 'voc-1', userId: 'old-user', profileId: 'emb-1', textShapeVersion: 2 }],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(tfidfCreate.mock.calls[0][0]).toMatchObject({ textShapeVersion: 2 })
  })
})

describe('restore field fidelity — 4.11 data-model additions', () => {
  const mockedIsLLMLogsDegraded = jest.requireMock('@/lib/database/backends/sqlite/llm-logs-client')
    .isLLMLogsDegraded as jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    mockedIsLLMLogsDegraded.mockReturnValue(true)
  })

  /** Columns added to chats in 4.11 (Storyteller mode, the Inventory). */
  const NEW_411_CHAT_FIELDS = {
    turnMode: 'storyteller',
    storytellerInviteFilter: true,
    equippedInventory: { 'char-1': ['lantern-1', 'pocketwatch-1'] },
  }

  /**
   * `chat_messages.storytellerBid` is a new column; `pascalMeta` (a JSON
   * column) grew `invokedBy: 'trigger'`, `triggerPhrase` and `intervention`.
   */
  const NEW_411_MESSAGE_FIELDS = {
    storytellerBid: { roundId: 'round-1', tier: 'act', plan: 'Pick the lock.', toolsNamed: ['run_custom'] },
    pascalMeta: {
      toolName: 'lockpick',
      invokedBy: 'trigger',
      triggerPhrase: 'picks the lock',
      intervention: { resolvedAt: '2026-10-20T00:00:00.000Z', decision: 'as-rolled', changed: [] },
    },
  }

  /** Three new chat_settings columns, plus `punctuationWarnings` inside the `smartTypographySettings` JSON. */
  const NEW_411_CHAT_SETTINGS_FIELDS = {
    smartTypographySettings: { displayQuotes: false, dashes: true, ellipsis: true, punctuationWarnings: false },
    customToolTriggers: true,
    customToolIntervention: false,
    composerSlashCommands: false,
    // Added in 4.15: the `#` document-reference menu toggle.
    composerDocReferences: false,
  }

  it('carries every new 4.11 chats and chat_messages column through restore', async () => {
    const { chatsCreate, insertTranscript } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'old-user',
            title: 'A Conversation',
            participants: [],
            tags: [],
            ...NEW_411_CHAT_FIELDS,
            messages: [{ id: 'msg-1', type: 'message', role: 'assistant', content: 'hello', ...NEW_411_MESSAGE_FIELDS }],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(chatsCreate.mock.calls[0][0]).toMatchObject(NEW_411_CHAT_FIELDS)
    expect(insertTranscript.mock.calls[0][1][0]).toMatchObject(NEW_411_MESSAGE_FIELDS)
  })

  it("carries a memory's keystone mark through restore", async () => {
    const { memoriesCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        memories: [
          { id: 'mem-1', characterId: 'char-1', content: 'A standing fact.', tags: [], keywords: [], relatedMemoryIds: [], keystone: true },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(memoriesCreate.mock.calls[0][0]).toMatchObject({ keystone: true })
  })

  it('carries every new 4.11 chat_settings column through restore', async () => {
    buildRepoMocks()
    primeArchive(
      makeBackupData({
        chatSettings: [{ id: 'settings-1', userId: 'old-user', ...NEW_411_CHAT_SETTINGS_FIELDS }],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(restoredPreferences()).toMatchObject(NEW_411_CHAT_SETTINGS_FIELDS)
  })

  it("carries a roleplay template's unmarked-text fields through restore", async () => {
    buildRepoMocks()
    const roleplayCreate = jest.fn().mockResolvedValue({})
    const globalRepos = mockedGetRepositories() as unknown as Record<string, unknown>
    mockedGetRepositories.mockReturnValue(
      new Proxy(globalRepos, {
        get(target, prop: string) {
          if (prop === 'roleplayTemplates') return repoStub({ create: roleplayCreate, findById: jest.fn().mockResolvedValue(null) })
          return target[prop]
        },
      }) as never
    )
    const unmarked = { unmarkedStyle: { style: 'qt-chat-narration' }, markdownAsterisks: false }
    primeArchive(
      makeBackupData({
        roleplayTemplates: [{ id: 'rt-1', userId: 'old-user', name: 'Plain Prose', ...unmarked }],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(roleplayCreate.mock.calls[0][0]).toMatchObject({ ...unmarked })
    // Restored under its backup id, so chats naming it still find it (#190).
    expect(roleplayCreate.mock.calls[0][1]).toEqual({ id: 'rt-1' })
  })

  it("carries an LLM log's storytellerRoundId and every Log entry through restore", async () => {
    buildRepoMocks()
    mockedIsLLMLogsDegraded.mockReturnValue(false)
    const llmLogsCreate = jest.fn().mockResolvedValue({})
    const logEntriesCreate = jest.fn().mockResolvedValue({})
    const globalRepos = mockedGetRepositories() as unknown as Record<string, unknown>
    mockedGetRepositories.mockReturnValue(
      new Proxy(globalRepos, {
        get(target, prop: string) {
          if (prop === 'llmLogs') return repoStub({ create: llmLogsCreate })
          if (prop === 'logEntries') return repoStub({ create: logEntriesCreate })
          return target[prop]
        },
      }) as never
    )
    const entry = {
      id: 'entry-1',
      message: 'The lock gave on the third try.',
      chatId: 'chat-1',
      characterId: null,
      createdAt: '2026-10-20T00:00:00.000Z',
      updatedAt: '2026-10-20T00:00:00.000Z',
    }
    primeArchive(
      makeBackupData({
        llmLogs: [{ id: 'log-1', userId: 'user-1', type: 'STORYTELLER_BID', storytellerRoundId: 'round-1', createdAt: '2026-10-20T00:00:00.000Z' }],
        logEntries: [entry],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: MODE })

    expect(llmLogsCreate.mock.calls[0][0]).toMatchObject({ type: 'STORYTELLER_BID', storytellerRoundId: 'round-1' })
    expect(logEntriesCreate).toHaveBeenCalledWith(
      { message: entry.message, chatId: 'chat-1', characterId: null },
      { id: 'entry-1', createdAt: entry.createdAt, updatedAt: entry.updatedAt }
    )
    expect(summary.logEntries).toBe(1)
  })

  it('skips the Log with a warning while the logs database is degraded', async () => {
    buildRepoMocks()
    primeArchive(
      makeBackupData({
        logEntries: [{ id: 'entry-1', message: 'x', chatId: 'chat-1', characterId: null, createdAt: 'a', updatedAt: 'a' }],
      })
    )

    const summary = await restore('/tmp/backup.zip', { mode: MODE })

    expect(summary.logEntries).toBe(0)
    expect(summary.warnings).toContain('Log entries were not restored because the logs database is in degraded mode')
  })
})

describe('restore field fidelity — 4.12 data-model additions', () => {
  const mockedIsLLMLogsDegraded = jest.requireMock('@/lib/database/backends/sqlite/llm-logs-client')
    .isLLMLogsDegraded as jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    mockedIsLLMLogsDegraded.mockReturnValue(true)
  })

  it('carries both kinds of established fact (Deus Ex Machina) through restore', async () => {
    const { insertTranscript } = buildRepoMocks()
    const seatLine = {
      id: 'msg-seat', type: 'message', role: 'USER', content: 'The bridge is gone.', isEstablishedFact: true,
    }
    const machineFact = {
      id: 'msg-fact', type: 'message', role: 'ASSISTANT', content: 'The river has risen.',
      opaqueContent: 'The river has risen.', participantId: null, systemSender: 'host',
      systemKind: 'established-fact', targetParticipantIds: null,
    }
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'old-user',
            title: 'A Conversation',
            participants: [],
            tags: [],
            messages: [seatLine, machineFact],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(insertTranscript.mock.calls[0][1][0]).toMatchObject({ isEstablishedFact: true })
    expect(insertTranscript.mock.calls[0][1][1]).toMatchObject({ systemSender: 'host', systemKind: 'established-fact' })
  })

  function profileArchive(profile: Record<string, unknown>) {
    primeArchive(
      makeBackupData({
        connectionProfiles: [
          {
            id: 'profile-1',
            userId: 'old-user',
            name: 'A Profile',
            createdAt: '2026-10-01T00:00:00.000Z',
            updatedAt: '2026-10-01T00:00:00.000Z',
            ...profile,
          },
        ],
      })
    )
  }

  it("carries a connection profile's maxImagesPerRequest through restore", async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive({ provider: 'OPENAI', supportsImageUpload: true, maxImagesPerRequest: 12 })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate).toHaveBeenCalledTimes(1)
    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('maxImagesPerRequest', 12)
  })

  it('restores an archive older than maxImagesPerRequest with the documented default of 4', async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive({ provider: 'OPENAI', supportsImageUpload: true })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate).toHaveBeenCalledTimes(1)
    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('maxImagesPerRequest', 4)
  })
})

describe('restore field fidelity — 4.13 data-model additions', () => {
  const mockedIsLLMLogsDegraded = jest.requireMock('@/lib/database/backends/sqlite/llm-logs-client')
    .isLLMLogsDegraded as jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    mockedIsLLMLogsDegraded.mockReturnValue(true)
  })

  function profileArchive(profile: Record<string, unknown>) {
    primeArchive(
      makeBackupData({
        connectionProfiles: [
          {
            id: 'profile-1',
            userId: 'old-user',
            name: 'A Profile',
            provider: 'ANTHROPIC',
            createdAt: '2026-11-01T00:00:00.000Z',
            updatedAt: '2026-11-01T00:00:00.000Z',
            ...profile,
          },
        ],
      })
    )
  }

  it("carries a connection profile's toolResultVerbatimTurns through restore", async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive({ toolResultVerbatimTurns: 12 })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate).toHaveBeenCalledTimes(1)
    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('toolResultVerbatimTurns', 12)
  })

  it('keeps a stored 0 (never elide) rather than reading it as absent', async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive({ toolResultVerbatimTurns: 0 })

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('toolResultVerbatimTurns', 0)
  })

  it('restores an archive older than toolResultVerbatimTurns with the documented default of 3', async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive({})

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate.mock.calls[0][0]).toHaveProperty('toolResultVerbatimTurns', 3)
  })
})

describe('restore field fidelity — 4.14 data-model additions', () => {
  const mockedGetFile = getFileFromExtractedBackup as jest.MockedFunction<typeof getFileFromExtractedBackup>
  const mockedWriteBytes = writeLibraryFileBytes as jest.MockedFunction<typeof writeLibraryFileBytes>

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it("carries a Calliope conversation's chatType and themeDraftId through restore", async () => {
    const { chatsCreate } = buildRepoMocks()
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-calliope',
            userId: 'old-user',
            title: 'On the Rains palette',
            participants: [],
            tags: [],
            chatType: 'calliope',
            themeDraftId: 'rains-variant',
            messages: [],
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(chatsCreate).toHaveBeenCalledTimes(1)
    expect(chatsCreate.mock.calls[0][0]).toMatchObject({ chatType: 'calliope', themeDraftId: 'rains-variant' })
  })

  it("carries a generated picture's generationModeration through restore", async () => {
    const { filesCreate } = buildRepoMocks()
    mockedGetFile.mockResolvedValue(Buffer.from('picture-bytes'))
    mockedWriteBytes.mockResolvedValue({
      storageKey: 'mount-blob:store-1:blob-1',
      storedMimeType: 'image/webp',
      sizeBytes: 13,
      sha256: 'b'.repeat(64),
    } as never)
    primeArchive(
      makeBackupData({
        files: [
          {
            id: 'file-1',
            userId: 'old-user',
            originalFilename: 'avatar.webp',
            mimeType: 'image/webp',
            size: 13,
            sha256: 'b'.repeat(64),
            source: 'GENERATED',
            category: 'IMAGE',
            linkedTo: [],
            tags: [],
            storageKey: 'files/file-1.webp',
            generationModeration: 'uncensored-failover',
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    // The replayed row's meta rides with its write; no `files` row (refactor 4.17 Phase 11).
    expect(filesCreate).not.toHaveBeenCalled()
    expect(mockedWriteBytes).toHaveBeenCalledTimes(1)
    expect(mockedWriteBytes.mock.calls[0][0].meta).toHaveProperty('generationModeration', 'uncensored-failover')
  })
})

describe('restore field fidelity — 4.15 data-model additions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  /** The ten usage-ledger columns that replaced the profile's single total (split-profile-usage-counters-v1). */
  const PROFILE_USAGE_LEDGERS = {
    chatCallCount: 41,
    chatPromptTokens: 120000,
    chatCompletionTokens: 18000,
    chatCacheReadTokens: 90000,
    chatCacheWriteTokens: 4000,
    automaticCallCount: 77,
    automaticPromptTokens: 60000,
    automaticCompletionTokens: 9000,
    automaticCacheReadTokens: 2500,
    automaticCacheWriteTokens: 300,
  }

  function profileArchive(profile: Record<string, unknown>) {
    primeArchive(
      makeBackupData({
        connectionProfiles: [
          {
            id: 'profile-1',
            userId: 'old-user',
            name: 'A Profile',
            provider: 'ANTHROPIC',
            createdAt: '2026-11-20T00:00:00.000Z',
            updatedAt: '2026-11-20T00:00:00.000Z',
            ...profile,
          },
        ],
      })
    )
  }

  it("carries a connection profile's chat and automatic usage ledgers through restore", async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive(PROFILE_USAGE_LEDGERS)

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(connectionsCreate).toHaveBeenCalledTimes(1)
    expect(connectionsCreate.mock.calls[0][0]).toMatchObject(PROFILE_USAGE_LEDGERS)
  })

  it("maps an older archive's single usage total into the chat ledger and drops the retired keys", async () => {
    const { connectionsCreate } = buildRepoMocks()
    profileArchive({ totalTokens: 1500, totalPromptTokens: 1000, totalCompletionTokens: 500, messageCount: 7 })

    await restore('/tmp/backup.zip', { mode: MODE })

    const restored = connectionsCreate.mock.calls[0][0]
    expect(restored).toMatchObject({ chatCallCount: 7, chatPromptTokens: 1000, chatCompletionTokens: 500 })
    for (const retired of ['totalTokens', 'totalPromptTokens', 'totalCompletionTokens', 'messageCount']) {
      expect(restored).not.toHaveProperty(retired)
    }
  })

  it("carries a chat's prompt-cache totals and autonomous-run spend through restore", async () => {
    const { chatsCreate } = buildRepoMocks()
    const newChatFields = { totalCacheReadTokens: 52000, totalCacheWriteTokens: 3100, runSpendUSD: 0.42 }
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-1',
            userId: 'old-user',
            title: 'A Conversation',
            participants: [],
            tags: [],
            messages: [],
            ...newChatFields,
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(chatsCreate).toHaveBeenCalledTimes(1)
    expect(chatsCreate.mock.calls[0][0]).toMatchObject(newChatFields)
  })

  it('carries every new 4.15 chat_settings column through restore', async () => {
    buildRepoMocks()
    const newSettingsFields = { timezone: 'America/Chicago', composerDocReferences: false }
    primeArchive(
      makeBackupData({
        chatSettings: [
          {
            id: 'settings-1',
            userId: 'old-user',
            createdAt: '2026-11-20T00:00:00.000Z',
            updatedAt: '2026-11-20T00:00:00.000Z',
            ...newSettingsFields,
          },
        ],
      })
    )

    await restore('/tmp/backup.zip', { mode: MODE })

        expect(restoredPreferences()).toMatchObject(newSettingsFields)
  })
})

describe('restore field fidelity — 4.16 data-model additions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  const PARKED_SEAT_ID = '00000000-0000-4000-8000-0000000000a1'
  const PLAIN_SEAT_ID = '00000000-0000-4000-8000-0000000000a2'
  const ARCHIVED_CHAR_ID = '00000000-0000-4000-8000-0000000000c1'
  const PRESENT_CHAR_ID = '00000000-0000-4000-8000-0000000000c2'

  /**
   * A chat whose character was archived: the archive parked a silent seat at
   * 'absent' and recorded what it held in `archivedFromStatus`, inside the
   * chats.participants JSON. Lost on restore, a later rehydrate would leave
   * the seat absent instead of giving it back its silence.
   */
  function parkedSeatArchive() {
    primeArchive(
      makeBackupData({
        chats: [
          {
            id: 'chat-parked',
            userId: 'old-user',
            title: 'A Conversation Put Away',
            tags: [],
            messages: [],
            participants: [
              {
                id: PARKED_SEAT_ID,
                type: 'CHARACTER',
                characterId: ARCHIVED_CHAR_ID,
                controlledBy: 'llm',
                status: 'absent',
                archivedFromStatus: 'silent',
                displayOrder: 0,
                isActive: true,
                hasHistoryAccess: false,
                createdAt: '2026-12-01T00:00:00.000Z',
                updatedAt: '2026-12-01T00:00:00.000Z',
              },
              {
                id: PLAIN_SEAT_ID,
                type: 'CHARACTER',
                characterId: PRESENT_CHAR_ID,
                controlledBy: 'llm',
                status: 'active',
                displayOrder: 1,
                isActive: true,
                hasHistoryAccess: false,
                createdAt: '2026-12-01T00:00:00.000Z',
                updatedAt: '2026-12-01T00:00:00.000Z',
              },
            ],
          },
        ],
      })
    )
  }

  it("carries a parked seat's archivedFromStatus through restore", async () => {
    const { chatsCreate } = buildRepoMocks()
    parkedSeatArchive()

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(chatsCreate).toHaveBeenCalledTimes(1)
    const participants = chatsCreate.mock.calls[0][0].participants as Array<Record<string, unknown>>
    expect(participants).toHaveLength(2)
    const parked = participants.find((p) => p.characterId === ARCHIVED_CHAR_ID)!
    expect(parked.status).toBe('absent')
    expect(parked.archivedFromStatus).toBe('silent')
    // A seat that was never parked does not gain the field.
    const plain = participants.find((p) => p.characterId === PRESENT_CHAR_ID)!
    expect(plain).not.toHaveProperty('archivedFromStatus')
  })

  it('keeps archivedFromStatus when the restored participants are parsed for the chats row', async () => {
    const { chatsCreate } = buildRepoMocks()
    parkedSeatArchive()

    await restore('/tmp/backup.zip', { mode: MODE })

    // The repository parses the payload with the chat schema before writing
    // the participants JSON; a field the schema did not declare would be
    // stripped there.
    const stored = ChatMetadataBaseSchema
      .pick({ participants: true })
      .parse({ participants: chatsCreate.mock.calls[0][0].participants })
    const parked = stored.participants.find((p) => p.characterId === ARCHIVED_CHAR_ID)!
    expect(parked.archivedFromStatus).toBe('silent')
    const plain = stored.participants.find((p) => p.characterId === PRESENT_CHAR_ID)!
    expect(plain.archivedFromStatus).toBeUndefined()
  })
})

describe('restore of default profiles (#512)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  function defaultsArchive() {
    const profile = (id: string, extra: Record<string, unknown>) => ({
      id,
      userId: 'old-user',
      name: `Profile ${id}`,
      provider: 'OPENAI',
      modelName: 'some-model',
      isDefault: true,
      ...ARCHIVED_AT,
      ...extra,
    })
    primeArchive(
      makeBackupData({
        connectionProfiles: [profile('11111111-1111-4111-8111-111111111111', {})],
        imageProfiles: [profile('22222222-2222-4222-8222-222222222222', { parameters: {} })],
        embeddingProfiles: [profile('33333333-3333-4333-8333-333333333333', {})],
      })
    )
  }

  it('Import as New Data (new-account) brings no profile in as the default', async () => {
    const { connectionsCreate, imageProfilesCreate, embeddingProfilesCreate } = buildRepoMocks()
    defaultsArchive()

    await restore('/tmp/backup.zip', { mode: 'new-account' })

    for (const create of [connectionsCreate, imageProfilesCreate, embeddingProfilesCreate]) {
      expect(create).toHaveBeenCalledTimes(1)
      expect(create.mock.calls[0][0]).toHaveProperty('isDefault', false)
    }
  })

  it('replace mode keeps the archive\'s own default flags (the destination was emptied first)', async () => {
    const { connectionsCreate, imageProfilesCreate, embeddingProfilesCreate } = buildRepoMocks()
    defaultsArchive()

    await restore('/tmp/backup.zip', { mode: 'replace' })

    for (const create of [connectionsCreate, imageProfilesCreate, embeddingProfilesCreate]) {
      expect(create).toHaveBeenCalledTimes(1)
      expect(create.mock.calls[0][0]).toHaveProperty('isDefault', true)
    }
  })
})

describe('restore of profile names (refactor 4.17 profile kernel, Phase 8)', () => {
  // The name helpers are mocked to identity for the rest of this file; this
  // block runs the real rule.
  beforeEach(() => {
    jest.clearAllMocks()
    const actual = jest.requireActual('@/lib/profiles/names')
    const names = jest.requireMock('@/lib/profiles/names') as Record<string, jest.Mock>
    names.normalizeProfileName.mockImplementation(actual.normalizeProfileName)
    names.makeUniqueProfileName.mockImplementation(actual.makeUniqueProfileName)
  })

  afterEach(() => {
    const names = jest.requireMock('@/lib/profiles/names') as Record<string, jest.Mock>
    names.normalizeProfileName.mockImplementation((n: string) => n)
    names.makeUniqueProfileName.mockImplementation((n: string) => n)
  })

  /** A backup made before the name rule: two image and two embedding profiles differ only in case. */
  function duplicateNamesArchive() {
    const profile = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
      id,
      name,
      provider: 'OPENAI',
      modelName: 'some-model',
      isDefault: false,
      ...ARCHIVED_AT,
      ...extra,
    })
    primeArchive(
      makeBackupData({
        imageProfiles: [
          profile('22222222-2222-4222-8222-222222222221', 'Flux', { parameters: {} }),
          profile('22222222-2222-4222-8222-222222222222', 'flux', { parameters: {} }),
        ],
        embeddingProfiles: [
          profile('33333333-3333-4333-8333-333333333331', 'Index'),
          profile('33333333-3333-4333-8333-333333333332', ' INDEX '),
        ],
      })
    )
  }

  it.each(['replace', 'new-account'] as const)('claims a free name for each image and embedding profile (%s)', async (mode) => {
    const { imageProfilesCreate, embeddingProfilesCreate } = buildRepoMocks()
    duplicateNamesArchive()

    await restore('/tmp/backup.zip', { mode })

    expect(imageProfilesCreate.mock.calls.map((call) => call[0].name)).toEqual(['Flux', 'flux (2)'])
    expect(embeddingProfilesCreate.mock.calls.map((call) => call[0].name)).toEqual(['Index', 'INDEX (2)'])
  })
})

describe('restore applies the plugin on/off choices at once (#609)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  function pluginConfig(pluginName: string, enabled: boolean | undefined, config: Record<string, unknown> = {}) {
    return {
      id: `cfg-${pluginName}`,
      pluginName,
      config,
      ...(enabled === undefined ? {} : { enabled }),
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
    }
  }

  it('writes each choice, on and off, through persistPluginEnablement and reloads the plugins once', async () => {
    buildRepoMocks()
    primeArchive(makeBackupData({
      pluginConfigs: [
        pluginConfig('qtap-plugin-loaded', false, { depth: 2 }),
        pluginConfig('qtap-plugin-unloaded', true),
        pluginConfig('qtap-plugin-undecided', undefined, { units: 'metric' }),
      ],
    }))

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mockPersistPluginEnablement.mock.calls).toEqual([
      ['qtap-plugin-loaded', false],
      ['qtap-plugin-unloaded', true],
    ])
    expect(mockReloadPlugins).toHaveBeenCalledTimes(1)
    expect(summary.pluginConfigs).toBe(3)
  })

  it('does not reload when the backup carries no on/off choice', async () => {
    buildRepoMocks()
    primeArchive(makeBackupData({ pluginConfigs: [pluginConfig('qtap-plugin-undecided', undefined)] }))

    await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mockPersistPluginEnablement).not.toHaveBeenCalled()
    expect(mockReloadPlugins).not.toHaveBeenCalled()
  })

  it('adds a warning when reloading plugins returns a failed result (S15.P7)', async () => {
    buildRepoMocks()
    mockReloadPlugins.mockResolvedValueOnce({
      kind: 'failed',
      stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
      warnings: [],
      errors: [{ plugin: 'system', error: 'registry exploded' }],
    } as never)
    primeArchive(makeBackupData({ pluginConfigs: [pluginConfig('qtap-plugin-loaded', false)] }))

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(mockReloadPlugins).toHaveBeenCalledTimes(1)
    expect(summary.warnings.some((w) => /plugin on\/off choices were restored/i.test(w))).toBe(true)
  })
})

describe("restore drops the job child's memory index once the memories are written (#1012)", () => {
  const listener = jest.fn<void, [string]>()

  beforeEach(() => {
    jest.clearAllMocks()
    setMemoryIndexChildListener(listener)
  })

  afterEach(() => {
    setMemoryIndexChildListener(null)
  })

  const row = (id: string, characterId: string) => ({
    ...ARCHIVED_AT,
    id,
    characterId,
    content: id,
    tags: [],
    keywords: [],
    relatedMemoryIds: [],
  })

  it('names each character once, after the last memory is written', async () => {
    const { memoriesCreate } = buildRepoMocks()
    primeArchive(makeBackupData({
      memories: [row('mem-1', 'char-1'), row('mem-2', 'char-2'), row('mem-3', 'char-1')],
    }))

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(memoriesCreate).toHaveBeenCalledTimes(3)
    expect(listener.mock.calls.map(([id]) => id).sort()).toEqual(['char-1', 'char-2'])
    expect(Math.min(...listener.mock.invocationCallOrder))
      .toBeGreaterThan(Math.max(...memoriesCreate.mock.invocationCallOrder))
  })

  it('still names the characters whose memories were written when another row fails', async () => {
    const { memoriesCreate } = buildRepoMocks()
    memoriesCreate.mockRejectedValueOnce(new Error('invalid_union'))
    primeArchive(makeBackupData({
      memories: [row('mem-1', 'char-1'), row('mem-2', 'char-2')],
    }))

    await restore('/tmp/backup.zip', { mode: MODE })

    expect(listener.mock.calls).toEqual([['char-2']])
  })
})
