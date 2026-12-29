/**
 * The two other routes that answer a preference as its card shows it (refactor
 * 5.1, S1.P15): the theme, which its card edits, and the minutes of the
 * auto-lock, which must run as the card says. Over a real table.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: { getPepperState: () => 'resolved', isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true, isPepperResolved: () => true, getPhase: () => 'complete', getStructuralProblems: () => [], getStartupStop: () => null },
}))
jest.mock('@/lib/startup/dbkey', () => ({ getDbKeyState: () => 'resolved', getHasUserPassphrase: () => true }))

import { getServerSession } from '@/lib/auth/session'
import { GET as unlockGet } from '@/server/routes/v1/system/unlock/route'
import { GET as profileGet } from '@/server/routes/v1/user/profile/route'
import { useFakeRepositories } from '../../../../../../helpers/fake-repositories'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../../../helpers/instance-settings-table'

let table: InstanceSettingsTable

beforeEach(() => {
  table = openInstanceSettingsTable()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  useFakeRepositories({ users: { findById: async () => ({ id: 'user-1' }) as never } })
})
afterEach(() => table.close())

it('the theme keeps its good fields', async () => {
  table.store('themePreference', { activeThemeId: 'brass', colorMode: 'mauve' })
  const res = await profileGet(new Request('http://localhost:3000/api/v1/user/profile?action=theme-preference'))
  expect((await res.json()).data).toMatchObject({ activeThemeId: 'brass', colorMode: 'system' })
})

it('an auto-lock that is on stays on when its minutes are damaged', async () => {
  table.store('autoLockSettings', { enabled: true, idleMinutes: 0 })
  const res = await unlockGet(new Request('http://localhost:3000/api/v1/system/unlock'))
  expect(await res.json()).toMatchObject({ state: 'resolved', autoLockMinutes: 15 })
})
