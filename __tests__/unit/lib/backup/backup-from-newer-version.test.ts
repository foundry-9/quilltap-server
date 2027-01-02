/**
 * A backup made by a newer Quilltap (refactor 5.1, S15.P3, L288). A replace
 * with one is refused before anything is deleted, and Import as New Data goes
 * on with a warning. What stands around the refusal is mocked: no row is read.
 */

import { restore } from '@/lib/backup/restore/restore'
import { previewRestore } from '@/lib/backup/restore/preview'
import { cleanupDir, parseBackupZip } from '@/lib/backup/restore/archive'
import { deleteUserData } from '@/lib/backup/restore/delete-service'
import { markRestoreUnfinished } from '@/lib/instance-settings/unfinished-restore'
import { withJobsSuspended } from '@/lib/background-jobs/suspension'
import { useFakeRepositories } from '../../../helpers/fake-repositories'
import packageJson from '@/package.json'

jest.mock('@/lib/backup/restore/archive', () => ({
  parseBackupZip: jest.fn(),
  getFileFromExtractedBackup: jest.fn(),
  cleanupDir: jest.fn(),
}))
jest.mock('@/lib/backup/restore/archive-guard', () => ({ listNpmPluginsInExtractedBackup: jest.fn(async () => []) }))
jest.mock('@/lib/backup/restore/delete-service', () => ({ deleteUserData: jest.fn() }))
jest.mock('@/lib/background-jobs/suspension', () => ({ withJobsSuspended: jest.fn() }))
jest.mock('@/lib/instance-settings/unfinished-restore', () => ({
  RESTORE_UNFINISHED: 'restore_unfinished_v1',
  markRestoreUnfinished: jest.fn(),
  clearRestoreUnfinished: jest.fn(),
}))
// The end of every restore, which comes after a refusal inside the restore itself.
const mockReconcile = jest.fn(async () => null)
jest.mock('@/lib/mount-index/watcher', () => ({ reconcileMountWatchersOrWarning: () => mockReconcile() }))

const [major, minor] = packageJson.version.split('.').map(Number)
const NEWER = `${major}.${minor + 1}.0`

const LISTS = [
  'characters', 'tags', 'connectionProfiles', 'imageProfiles', 'embeddingProfiles', 'files', 'promptTemplates',
  'roleplayTemplates', 'providerModels', 'projects', 'llmLogs', 'chats', 'memories',
]
const madeBy = (manifest: unknown) => jest.mocked(parseBackupZip).mockResolvedValue({
  data: { ...Object.fromEntries(LISTS.map((key) => [key, []])), manifest } as never,
  extractDir: '/tmp/qt-test-extract',
  rootFolder: '',
})
const failureOf = (mode: 'replace' | 'new-account') => restore('/tmp/b.zip', { mode }).then(() => null, (error: unknown) => error)

beforeEach(() => {
  jest.clearAllMocks()
  useFakeRepositories()
  jest.mocked(withJobsSuspended).mockRejectedValue(new Error('the replace went on'))
})

it.each([NEWER, ` ${major + 1}.0.0-dev.3 `])('refuses a replace with a backup made by %s, and nothing is touched', async (appVersion) => {
  madeBy({ appVersion })

  const error = await failureOf('replace')

  expect(error).toMatchObject({ code: 'BACKUP_FROM_NEWER_VERSION', newerVersion: appVersion.trim(), message: expect.stringContaining(appVersion.trim()) })
  expect(String(error)).toContain('nothing has been deleted')
  expect(withJobsSuspended).not.toHaveBeenCalled()
  expect(deleteUserData).not.toHaveBeenCalled()
  expect(markRestoreUnfinished).not.toHaveBeenCalled()
  expect(mockReconcile).not.toHaveBeenCalled()
  expect(cleanupDir).toHaveBeenCalledWith('/tmp/qt-test-extract')
})

it('says so before it asks for what the backup lacks: accepting that would not help', async () => {
  madeBy({ appVersion: NEWER, unread: [{ kind: 'table', contents: 'the tags' }] })
  expect(await failureOf('replace')).toMatchObject({ code: 'BACKUP_FROM_NEWER_VERSION' })
})

it.each([
  ['this version', { appVersion: packageJson.version }],
  ['an older one', { appVersion: '4.20.0' }],
  ['no version', {}],
  ['a version that is none', { appVersion: 'tomorrow' }],
  ['a version that is no text', { appVersion: 99 }],
  ['no manifest', undefined],
])('lets a replace go on with a backup that names %s', async (_what, manifest) => {
  madeBy(manifest)
  expect(String(await failureOf('replace'))).toContain('the replace went on')
})

it('tells the preview, so that nobody confirms a replace first', async () => {
  madeBy({ appVersion: NEWER })
  expect(await previewRestore('/tmp/b.zip')).toMatchObject({ newerVersion: NEWER })
  madeBy({ appVersion: packageJson.version })
  expect(await previewRestore('/tmp/b.zip')).not.toHaveProperty('newerVersion')
})
