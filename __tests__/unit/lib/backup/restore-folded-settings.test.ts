/**
 * Restoring the instance-wide preferences once the `chat_settings` row has
 * folded into `instance_settings` keys (refactor 4.17 spec 6, §5.4).
 *
 * An archive of format 1–4 carries the preferences as a row in
 * `data/chat-settings.json`; a format-5 archive carries them as keys in the
 * instance-settings dump. Either way the restore applies them under the
 * preference rules of §5.1: a replace restore writes the archive's, a
 * new-account restore writes only where the instance has none of its own.
 *
 * T-c: a new-account restore into an instance with its own settings used to
 * fail the row's create on `UNIQUE("userId")` and report a failed row.
 * T-d: a new-account restore used to leave `tagStyles` keyed by the backup's
 * tag ids and `memoryMaintenance.perCharacterCapOverrides` keyed by the
 * backup's character ids.
 *
 * Everything is observed through the public reader (`getInstanceSettings`,
 * `getMemoryMaintenanceSettings`) over a real SQLite `instance_settings`
 * table; the restore's other repositories are stand-ins.
 */

import path from 'path'
import { restore } from '@/lib/backup/restore/restore'
import { parseBackupZip } from '@/lib/backup/restore/archive'
import { getRepositories } from '@/lib/repositories/factory'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'
import { rawQuery } from '@/lib/database/manager'
import {
  getInstanceSettings,
  getMemoryMaintenanceSettings,
  isFileReferenceRetargetDone,
  isFileReferenceSweepArchiveDone,
  updateInstanceSettings,
} from '@/lib/instance-settings'
import { dumpInstanceSettingRowsSync } from '@/lib/instance-settings/raw-sync'
import { classOfInstanceSettingKey } from '@/lib/instance-settings/keys'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { UuidRemapper } from '@/lib/backup/uuid-remapper'
import { deleteInstancePreferences } from '@/lib/instance-settings/restore-rows'

jest.mock('@/lib/backup/restore/archive', () => ({
  parseBackupZip: jest.fn(),
  getFileFromExtractedBackup: jest.fn(),
  cleanupDir: jest.fn(),
}))
jest.mock('@/lib/backup/restore/delete-service', () => ({ deleteUserData: jest.fn() }))
jest.mock('@/lib/memory/index-store', () => ({ memoryIndex: { reloadAll: jest.fn() } }))
jest.mock('@/lib/file-storage/library-file-writer', () => ({ writeLibraryFileBytes: jest.fn() }))
jest.mock('@/lib/paths', () => ({
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-test-plugins'),
  getFilesDir: jest.fn(() => '/tmp/qt-backup-test-absent-files'),
  getThemesDir: jest.fn(() => '/tmp/qt-test-themes'),
}))
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ isLLMLogsDegraded: jest.fn(() => true) }))
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  isMountIndexDegraded: jest.fn(() => true),
  getRawMountIndexDatabase: jest.fn(() => null),
}))
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__foldedSettingsDb),
}))
jest.mock('@/lib/profiles/names', () => ({
  normalizeProfileName: jest.fn((n: string) => n),
  makeUniqueProfileName: jest.fn((n: string) => n),
}))

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

// Fixed ids, as an archive written on another instance would hold them.
const OLD_TAG_ID = '0a0a0a0a-0000-4000-8000-00000000000a'
const OLD_CHARACTER_ID = '0b0b0b0b-0000-4000-8000-00000000000b'
const ARCHIVED_ROW_ID = '0c0c0c0c-0000-4000-8000-00000000000c'
const ARCHIVED_AT = '2026-07-01T00:00:00.000Z'

let db: any

/** A repository stand-in whose every other method resolves to []. */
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

function archive(backupFormat: number, overrides: Record<string, unknown>) {
  const data: Record<string, unknown> = { manifest: { backupFormat } }
  for (const key of EMPTY_COLLECTIONS) data[key] = []
  Object.assign(data, overrides)
  jest.mocked(parseBackupZip).mockResolvedValue({ data: data as never, extractDir: '/tmp/qt-test-extract', rootFolder: '' })
}

/** A row as a format-1–4 archive carries it in `data/chat-settings.json`. */
function archivedRow(fields: Record<string, unknown>) {
  return { id: ARCHIVED_ROW_ID, userId: SINGLE_USER_ID, createdAt: ARCHIVED_AT, updatedAt: ARCHIVED_AT, ...fields }
}

/** Every id the new-account remap issues, old → new. */
let issued: Map<string, string>
let chatSettingsRepository: Record<string, jest.Mock>

beforeEach(() => {
  jest.clearAllMocks()
  db = new Database(':memory:')
  ;(global as Record<string, unknown>).__foldedSettingsDb = db
  db.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')

  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: unknown[] = []) => {
    const statement = db.prepare(sql)
    return statement.reader ? statement.all(...params) : (statement.run(...params), [])
  }) as never)

  // The frozen table's repository: the restore must not reach it.
  chatSettingsRepository = repoStub() as Record<string, jest.Mock>
  const globalRepos = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === 'chatSettings') return chatSettingsRepository
      if (prop === 'characters') return repoStub({ findByIdRaw: jest.fn(async (id: string) => ({ id, userId: SINGLE_USER_ID })) })
      return repoStub()
    },
  })
  const userRepos = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === 'connections') return repoStub({ findAll: jest.fn().mockResolvedValue([]) })
      return repoStub()
    },
  })
  jest.mocked(getRepositories).mockReturnValue(plainRepositoryMocks(globalRepos, userRepos) as never)

  issued = new Map()
  const remap = UuidRemapper.prototype.remap
  jest.spyOn(UuidRemapper.prototype, 'remap').mockImplementation(function (this: UuidRemapper, oldUuid: string) {
    const next = remap.call(this, oldUuid)
    issued.set(oldUuid, next)
    return next
  })
})

afterEach(() => {
  jest.restoreAllMocks()
  db.close()
})

/** A failed-row warning about the settings, in either shape. */
const settingsFailures = (warnings: string[]) => warnings.filter((w) => /settings/i.test(w) && /fail/i.test(w))

describe('restoring a format-4 archive (the row in chat-settings.json)', () => {
  it('replace mode: the archived row becomes the instance settings', async () => {
    archive(4, { chatSettings: [archivedRow({ timezone: 'Asia/Tokyo', customTools: false, composerEmoji: false })] })

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(settingsFailures(summary.warnings)).toEqual([])
    const settings = await getInstanceSettings()
    expect(settings).toMatchObject({ timezone: 'Asia/Tokyo', customTools: false, composerEmoji: false })
    // Keys, not a row: the frozen table is left alone.
    expect(chatSettingsRepository.create).not.toHaveBeenCalled()
  })

  it('new-account mode into an empty instance: the archived row is written', async () => {
    archive(4, { chatSettings: [archivedRow({ timezone: 'Asia/Tokyo', autoScrollOnResponseComplete: true })] })

    const summary = await restore('/tmp/backup.zip', { mode: 'new-account' })

    expect(settingsFailures(summary.warnings)).toEqual([])
    expect(await getInstanceSettings()).toMatchObject({ timezone: 'Asia/Tokyo', autoScrollOnResponseComplete: true })
  })

  it('T-c: new-account mode into an instance with its own settings keeps them, with no failed row', async () => {
    await updateInstanceSettings({ timezone: 'Europe/Paris', customTools: false })
    archive(4, { chatSettings: [archivedRow({ timezone: 'Asia/Tokyo', customTools: true })] })

    const summary = await restore('/tmp/backup.zip', { mode: 'new-account' })

    expect(settingsFailures(summary.warnings)).toEqual([])
    expect(await getInstanceSettings()).toMatchObject({ timezone: 'Europe/Paris', customTools: false })
  })

  /** A format-4 archive holding one tag, one character, a tag style and a cap override for them. */
  function archiveWithTagAndCharacter() {
    archive(4, {
      tags: [{ id: OLD_TAG_ID, userId: 'old-user', name: 'Harbour', nameLower: 'harbour', createdAt: ARCHIVED_AT, updatedAt: ARCHIVED_AT }],
      characters: [{ id: OLD_CHARACTER_ID, userId: 'old-user', name: 'Verity Ashdown', tags: [], createdAt: ARCHIVED_AT, updatedAt: ARCHIVED_AT }],
      chatSettings: [archivedRow({ tagStyles: { [OLD_TAG_ID]: { foregroundColor: '#112233', backgroundColor: '#ddeeff', bold: true } } })],
      instanceSettings: [
        { key: 'memoryMaintenance', value: JSON.stringify({ enabled: true, perCharacterCap: 2000, perCharacterCapOverrides: { [OLD_CHARACTER_ID]: 750 } }) },
      ],
    })
  }

  it('T-d: new-account mode re-keys tag styles by the restored tags', async () => {
    archiveWithTagAndCharacter()

    await restore('/tmp/backup.zip', { mode: 'new-account' })

    const newTagId = issued.get(OLD_TAG_ID)
    expect(newTagId).toBeDefined()
    const { tagStyles } = await getInstanceSettings()
    expect(Object.keys(tagStyles)).toEqual([newTagId])
    expect(tagStyles[newTagId!]).toMatchObject({ foregroundColor: '#112233', bold: true })
  })

  it('T-d: new-account mode re-keys per-character cap overrides by the restored characters', async () => {
    archiveWithTagAndCharacter()

    await restore('/tmp/backup.zip', { mode: 'new-account' })

    const newCharacterId = issued.get(OLD_CHARACTER_ID)
    expect(newCharacterId).toBeDefined()
    expect((await getMemoryMaintenanceSettings()).perCharacterCapOverrides).toEqual({ [newCharacterId!]: 750 })
  })

  it('reads a row for another user id when the archive holds no single-user row', async () => {
    archive(4, {
      chatSettings: [
        archivedRow({ userId: '0d0d0d0d-0000-4000-8000-00000000000d', updatedAt: '2026-07-02T00:00:00.000Z', timezone: 'America/Denver' }),
      ],
    })

    await restore('/tmp/backup.zip', { mode: 'replace' })

    expect((await getInstanceSettings()).timezone).toBe('America/Denver')
  })
})

describe('restoring a format-5 archive (preferences as keys)', () => {
  const dump = [
    { key: 'timezone', value: JSON.stringify('Asia/Tokyo') },
    { key: 'composer', value: JSON.stringify({ composerEmoji: false }) },
    { key: 'memoryRecall', value: JSON.stringify({ scopePolicy: 'down-weight', expandRelated: false }) },
  ]

  it('replace mode: the archived keys become the instance settings', async () => {
    await updateInstanceSettings({ timezone: 'Europe/Paris' })
    archive(5, { instanceSettings: dump })

    await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(await getInstanceSettings()).toMatchObject({ timezone: 'Asia/Tokyo', composerEmoji: false })
  })

  it('new-account mode: an instance preference is kept, an absent one is written, a setting key is upserted', async () => {
    await updateInstanceSettings({ timezone: 'Europe/Paris' })
    archive(5, { instanceSettings: dump })

    const summary = await restore('/tmp/backup.zip', { mode: 'new-account' })

    expect(settingsFailures(summary.warnings)).toEqual([])
    expect(await getInstanceSettings()).toMatchObject({ timezone: 'Europe/Paris', composerEmoji: false })
    const recall = db.prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get('memoryRecall')
    expect(JSON.parse(recall.value)).toMatchObject({ expandRelated: false })
  })
})

describe('an archive with both shapes', () => {
  it('prefers a key in the instance-settings dump over the same field from the row', async () => {
    archive(5, {
      chatSettings: [archivedRow({ timezone: 'America/Denver', customTools: false })],
      instanceSettings: [{ key: 'timezone', value: JSON.stringify('Asia/Tokyo') }],
    })

    await restore('/tmp/backup.zip', { mode: 'replace' })

    // The key wins where both speak; the row still supplies what only it holds.
    expect(await getInstanceSettings()).toMatchObject({ timezone: 'Asia/Tokyo', customTools: false })
  })
})

/**
 * The `state` keys (store pointers, timing, one-time upgrade markers) travel
 * in a backup like every other key: the backup dumps the whole table. A
 * replace restore writes them over the instance's own; a new-account restore
 * writes none of them, since each describes the database it came from.
 */
describe('state keys of instance_settings through a backup and a restore', () => {
  const ARCHIVED_SWEEP_AT = '2026-11-01T08:00:00.000Z'
  const INSTANCE_SWEEP_AT = '2026-12-15T21:30:00.000Z'

  /** Dump a source instance's table the way the backup does, and archive it. */
  function backUpSourceInstance() {
    const source = new Database(':memory:')
    source.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
    const put = source.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)')
    put.run('fileReferenceSweepArchive', JSON.stringify('done'))
    put.run('fileReferenceRetarget', JSON.stringify('done'))
    put.run('lastMaintenanceSweepAt', ARCHIVED_SWEEP_AT)
    put.run('timezone', JSON.stringify('Asia/Tokyo'))

    const target = (global as Record<string, unknown>).__foldedSettingsDb
    ;(global as Record<string, unknown>).__foldedSettingsDb = source
    let dumped: Array<{ key: string; value: string }>
    try {
      dumped = dumpInstanceSettingRowsSync() ?? []
    } finally {
      ;(global as Record<string, unknown>).__foldedSettingsDb = target
      source.close()
    }
    archive(5, { instanceSettings: dumped })
    return dumped
  }

  /** The restoring instance: its own preference and its own sweep time, no markers. */
  async function seedRestoringInstance() {
    await updateInstanceSettings({ timezone: 'Europe/Paris' })
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('lastMaintenanceSweepAt', INSTANCE_SWEEP_AT)
  }

  const stored = (key: string) =>
    (db.prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get(key) as { value: string } | undefined)?.value

  it('the backup carries the state keys', () => {
    expect(classOfInstanceSettingKey('fileReferenceSweepArchive')).toBe('state')
    expect(classOfInstanceSettingKey('fileReferenceRetarget')).toBe('state')
    expect(classOfInstanceSettingKey('lastMaintenanceSweepAt')).toBe('state')

    const dumped = backUpSourceInstance()

    expect(dumped).toEqual(expect.arrayContaining([
      { key: 'fileReferenceSweepArchive', value: JSON.stringify('done') },
      { key: 'fileReferenceRetarget', value: JSON.stringify('done') },
      { key: 'lastMaintenanceSweepAt', value: ARCHIVED_SWEEP_AT },
    ]))
  })

  it('replace mode writes the archived state keys over the instance\'s own', async () => {
    await seedRestoringInstance()
    backUpSourceInstance()

    const summary = await restore('/tmp/backup.zip', { mode: 'replace' })

    expect(settingsFailures(summary.warnings)).toEqual([])
    expect(await isFileReferenceSweepArchiveDone()).toBe(true)
    expect(await isFileReferenceRetargetDone()).toBe(true)
    expect(stored('lastMaintenanceSweepAt')).toBe(ARCHIVED_SWEEP_AT)
    expect((await getInstanceSettings()).timezone).toBe('Asia/Tokyo')
  })

  it('new-account mode still writes the store pointers', async () => {
    await seedRestoringInstance()
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('generalMountPointId', 'own-store')
    archive(5, { instanceSettings: [
      { key: 'generalMountPointId', value: 'backup-store' },
      { key: 'fileReferenceRetarget', value: JSON.stringify('done') },
    ] })

    const summary = await restore('/tmp/backup.zip', { mode: 'new-account' })

    expect(settingsFailures(summary.warnings)).toEqual([])
    // The pointer follows the restored store (no store with that id is in this
    // archive, so the remap leaves the id as it is); the marker is not written.
    expect(stored('generalMountPointId')).toBe('backup-store')
    expect(stored('fileReferenceRetarget')).toBeUndefined()
  })

  it('new-account mode writes no archived state key and keeps the instance\'s own', async () => {
    await seedRestoringInstance()
    expect(await isFileReferenceSweepArchiveDone()).toBe(false)
    backUpSourceInstance()

    const summary = await restore('/tmp/backup.zip', { mode: 'new-account' })

    expect(settingsFailures(summary.warnings)).toEqual([])
    // Absent on the instance: stays absent, so the instance's own work still runs.
    expect(await isFileReferenceSweepArchiveDone()).toBe(false)
    expect(await isFileReferenceRetargetDone()).toBe(false)
    expect(stored('fileReferenceSweepArchive')).toBeUndefined()
    expect(stored('fileReferenceRetarget')).toBeUndefined()
    // Present on the instance: its own value is kept.
    expect(stored('lastMaintenanceSweepAt')).toBe(INSTANCE_SWEEP_AT)
    // A preference the instance already has is kept.
    expect((await getInstanceSettings()).timezone).toBe('Europe/Paris')
  })
})

describe('deleteInstancePreferences (a replace restore clears them first)', () => {
  it('deletes the preference keys and leaves the settings and state keys', async () => {
    await updateInstanceSettings({ timezone: 'Europe/Paris', composerEmoji: false })
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('taboo', '{"phrases":[]}')
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('generalMountPointId', 'store-1')

    await expect(deleteInstancePreferences()).resolves.toBe(2)

    const keys = db.prepare('SELECT "key" FROM "instance_settings" ORDER BY "key"').all().map((r: { key: string }) => r.key)
    expect(keys).toEqual(['generalMountPointId', 'taboo'])
  })
})
