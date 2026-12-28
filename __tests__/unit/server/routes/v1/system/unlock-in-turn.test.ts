/**
 * `POST /api/v1/system/unlock` takes each passphrase attempt, an unlock or a
 * passphrase change, as one turn of the key actions, its count included.
 */

import { POST } from '@/server/routes/v1/system/unlock/route'
import { changePassphrase, getDbKeyState, getHasUserPassphrase, lockDbKey, unlockDbKey } from '@/lib/startup/dbkey'
import { FREE_ATTEMPTS, resetUnlockThrottle } from '@/lib/startup/unlock-throttle'
import { suspendProcessor } from '@/lib/background-jobs'
import { resumeDatabase } from '@/lib/database/manager'
import { startupState } from '@/lib/startup/startup-state'
import { allowRunsAfterUnlock } from '@/lib/process/stoppable-runs'

jest.mock('@/lib/background-jobs', () => ({
  suspendProcessor: jest.fn(),
  resumeProcessor: jest.fn(),
  suspendIntervalSchedulers: jest.fn(async () => undefined),
  resumeIntervalSchedulers: jest.fn(),
}))
jest.mock('@/lib/backup/temporary-storage', () => ({ discardTemporaryArchives: jest.fn(async () => undefined) }))
jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { suspend: jest.fn(async () => undefined), resume: jest.fn() },
}))
jest.mock('@/lib/characters/archive-reencrypt', () => ({
  reencryptArchiveBundles: jest.fn(async () => ({ total: 0, reencrypted: 0, failures: [] })),
}))
jest.mock('@/lib/startup/dbkey', () => ({
  changePassphrase: jest.fn(),
  getDbKeyState: jest.fn(),
  getHasUserPassphrase: jest.fn(),
  lockDbKey: jest.fn(),
  unlockDbKey: jest.fn(),
}))
// The global stand-in has only what the middleware reads.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    setPepperState: jest.fn(),
    getPepperState: jest.fn(() => 'resolved'),
    getPhase: jest.fn(() => 'complete'),
    setPhase: jest.fn(),
    isReady: jest.fn(() => true),
    isLockedMode: jest.fn(() => false),
  },
}))

const post = (action: string, body: Record<string, unknown> = {}) =>
  POST(new Request(`http://localhost/api/v1/system/unlock?action=${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
  resetUnlockThrottle()
  jest.mocked(getDbKeyState).mockReturnValue('resolved' as never)
  jest.mocked(lockDbKey).mockReset().mockImplementation(() => {
    jest.mocked(getDbKeyState).mockReturnValue('needs-passphrase' as never)
  })
  jest.mocked(getHasUserPassphrase).mockReturnValue(true)
  jest.mocked(unlockDbKey).mockReset().mockReturnValue(false as never)
  jest.mocked(changePassphrase).mockReset().mockReturnValue({ success: false, error: 'Current passphrase is incorrect' })
})

afterEach(() => {
  jest.restoreAllMocks()
  allowRunsAfterUnlock()
  resetUnlockThrottle()
})

it('counts unlock attempts one at a time', async () => {
  let finishLock: () => void = () => undefined
  const lockReached = new Promise<void>((reached) => {
    jest.mocked(suspendProcessor).mockImplementation(() => {
      reached()
      return new Promise<boolean>((resolve) => { finishLock = () => resolve(true) })
    })
  })
  const lock = post('lock')
  await lockReached

  const attempts = Array.from({ length: FREE_ATTEMPTS + 7 }, () => post('unlock', { passphrase: 'not this one' }))
  // Every one of them reaches the queue while the lock still holds it.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(unlockDbKey).not.toHaveBeenCalled()
  finishLock()

  expect((await lock).status).toBe(200)
  const statuses = (await Promise.all(attempts)).map((response) => response.status)
  expect(statuses.filter((status) => status === 401)).toHaveLength(FREE_ATTEMPTS)
  expect(statuses.filter((status) => status === 429)).toHaveLength(7)
  expect(unlockDbKey).toHaveBeenCalledTimes(FREE_ATTEMPTS)
})

describe('an unlock of an instance another tab has unlocked', () => {
  it.each([
    ['resolved', 'the right one'],
    ['resolved', 'not this one'],
    ['needs-vault-storage', 'not this one'],
  ])('is told so, and tests no passphrase (%s, %s)', async (state, passphrase) => {
    jest.mocked(getDbKeyState).mockReturnValue(state as never)
    // As the real one does with the key in hand.
    jest.mocked(unlockDbKey).mockImplementation(() => { throw new Error(`Cannot unlock database key in state: ${state}`) })
    jest.mocked(resumeDatabase).mockClear()
    jest.mocked(startupState.setPhase).mockClear()

    const response = await post('unlock', { passphrase })

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Quilltap is already unlocked.', code: 'ALREADY_UNLOCKED' })
    expect(unlockDbKey).not.toHaveBeenCalled()
    expect(resumeDatabase).not.toHaveBeenCalled()
    expect(startupState.setPhase).not.toHaveBeenCalled()
  })

  it('neither adds to the count of wrong attempts nor clears it', async () => {
    const attempt = async (state: string) => {
      jest.mocked(getDbKeyState).mockReturnValue(state as never)
      return (await post('unlock', { passphrase: 'not this one' })).status
    }
    for (let i = 1; i < FREE_ATTEMPTS; i++) expect(await attempt('needs-passphrase')).toBe(401)
    for (let i = 0; i < 3; i++) expect(await attempt('resolved')).toBe(409)
    // Not raised: the last free attempt is still there. Not cleared: it opens the wait.
    expect(await attempt('needs-passphrase')).toBe(401)
    expect(await attempt('needs-passphrase')).toBe(429)
  })
})

describe('a passphrase change', () => {
  const change = () => post('change-passphrase', { oldPassphrase: 'not this one', newPassphrase: 'a new one' })

  it('counts wrong attempts as an unlock does', async () => {
    const answers = await Promise.all(Array.from({ length: FREE_ATTEMPTS + 7 }, change))
    expect(answers.map((response) => response.status)).toEqual([
      ...Array(FREE_ATTEMPTS).fill(401),
      ...Array(7).fill(429),
    ])
    expect(Number(answers.at(-1)!.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(changePassphrase).toHaveBeenCalledTimes(FREE_ATTEMPTS)
  })

  it('shares one count with unlock', async () => {
    for (let i = 0; i < FREE_ATTEMPTS; i++) await change()
    expect((await post('unlock', { passphrase: 'not this one' })).status).toBe(429)
    expect(unlockDbKey).not.toHaveBeenCalled()
  })

  it('clears the count when it succeeds', async () => {
    for (let i = 1; i < FREE_ATTEMPTS; i++) await change()
    jest.mocked(changePassphrase).mockReturnValueOnce({ success: true })
    expect((await change()).status).toBe(200)
    for (let i = 0; i < FREE_ATTEMPTS; i++) expect((await change()).status).toBe(401)
  })

  it('is not counted when no passphrase was tried', async () => {
    jest.mocked(getDbKeyState).mockReturnValue('needs-passphrase' as never)
    for (let i = 0; i <= FREE_ATTEMPTS; i++) expect((await change()).status).toBe(400)
    expect(changePassphrase).not.toHaveBeenCalled()
  })
})
