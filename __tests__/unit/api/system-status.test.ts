/**
 * @jest-environment node
 *
 * GET /api/v1/system/status (API-contract spec §5.7): which Quilltap answers
 * on a port, whether it is ready or locked, and which instance-lock record it
 * holds. It answers before start-up finishes and while the database waits for
 * its passphrase, and its body carries six keys and no path.
 *
 * The lock here is a real one, taken in a temporary directory, so the test
 * makes the comparison a client makes: the lock file's `pid` and `startedAt`
 * against the body's `lock`.
 *
 * Guards: app/api/v1/system/status/route.ts,
 *         getInstanceLockOwnership in lib/database/backends/sqlite/instance-lock.ts
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { NextRequest } from 'next/server'

import { GET } from '@/app/api/v1/system/status/route'
import { startupState } from '@/lib/startup/startup-state'
import {
  acquireInstanceLock,
  getInstanceLockOwnership,
  releaseInstanceLock,
  stopLockHeartbeat,
} from '@/lib/database/backends/sqlite/instance-lock'
import { getRepositories } from '@/lib/repositories/factory'
import packageJson from '@/package.json'

// jest.setup.ts stands in a ready, unlocked start-up state; this test drives
// the real one through its phases.
jest.unmock('@/lib/startup/startup-state')

jest.mock('@/lib/logger', () => {
  const mockChild = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return {
    logger: {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: jest.fn(() => mockChild),
    },
  }
})

const URL_BASE = 'http://localhost/api/v1/system/status'

async function fetchStatus(query = ''): Promise<{ status: number; headers: Headers; body: Record<string, unknown> }> {
  const res = await GET(new NextRequest(`${URL_BASE}${query}`))
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> }
}

/** Every string anywhere in a JSON value, with the key it sits under. */
function stringsIn(value: unknown, key = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[key, value]]
  if (Array.isArray(value)) return value.flatMap((v) => stringsIn(v, key))
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => stringsIn(v, k))
  }
  return []
}

let dir: string
let lockPath: string

beforeEach(() => {
  startupState.reset()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-system-status-'))
  lockPath = path.join(dir, 'quilltap.lock')
})

afterEach(() => {
  stopLockHeartbeat()
  if (getInstanceLockOwnership()) releaseInstanceLock(lockPath)
  fs.rmSync(dir, { recursive: true, force: true })
  startupState.reset()
})

describe('GET /api/v1/system/status', () => {
  it('sends exactly the six fields, uncached', async () => {
    startupState.setPepperState('resolved')
    startupState.markReady()

    const { status, headers, body } = await fetchStatus()

    expect(status).toBe(200)
    expect(headers.get('Cache-Control')).toBe('no-store')
    expect(Object.keys(body).sort()).toEqual(['locked', 'lock', 'ready', 'service', 'uptimeSeconds', 'version'].sort())
    expect(body.service).toBe('quilltap')
    expect(body.version).toBe(packageJson.version)
    expect(Number.isInteger(body.uptimeSeconds)).toBe(true)
    expect(body.uptimeSeconds as number).toBeGreaterThanOrEqual(0)
    expect(body.ready).toBe(true)
    expect(body.locked).toBe(false)
  })

  it('sends lock: null before this process holds a lock', async () => {
    expect(getInstanceLockOwnership()).toBeNull()
    const { body } = await fetchStatus()
    expect(body.lock).toBeNull()
  })

  it('sends the pid and startedAt of the lock file it wrote, and null again once released', async () => {
    acquireInstanceLock(lockPath)
    const file = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid: number; startedAt: string }

    const { body } = await fetchStatus()
    expect(body.lock).toEqual({ pid: file.pid, startedAt: file.startedAt })
    // The comparison a client makes: both equal means this server holds that lock.
    const lock = body.lock as { pid: number; startedAt: string }
    expect(lock.pid).toBe(process.pid)
    expect(lock.startedAt).toBe(file.startedAt)
    // Only the pair: the record's hostname, environment and history stay out.
    expect(Object.keys(lock).sort()).toEqual(['pid', 'startedAt'])

    releaseInstanceLock(lockPath)
    expect((await fetchStatus()).body.lock).toBeNull()
  })

  it('holds no path-like string under any key, with a lock held', async () => {
    acquireInstanceLock(lockPath)
    const { body } = await fetchStatus()

    for (const [key, value] of stringsIn(body)) {
      expect({ key, value, pathLike: /[\\/]|^[A-Za-z]:|^~/.test(value) || value.includes(dir) }).toEqual({ key, value, pathLike: false })
    }
    expect(JSON.stringify(body)).not.toContain(dir)
    expect(JSON.stringify(body)).not.toContain(os.hostname())
  })

  it('answers while start-up is not ready, without waiting for it', async () => {
    startupState.setPepperState('resolved')
    startupState.setPhase('migrations')
    expect(startupState.isReady()).toBe(false)

    const { status, body } = await fetchStatus()

    expect(status).toBe(200)
    expect(body.ready).toBe(false)
    expect(body.locked).toBe(false)
  })

  it('answers while the database waits for its passphrase, touching no repository', async () => {
    // What instrumentation.ts does on a locked boot: the key state, then the
    // locked phase, and nothing else (no lock, no database, never ready).
    startupState.setPepperState('needs-passphrase')
    startupState.setPhase('locked')
    expect(startupState.isLockedMode()).toBe(true)

    const { status, body } = await fetchStatus()

    expect(status).toBe(200)
    expect(body.locked).toBe(true)
    expect(body.ready).toBe(false)
    expect(body.lock).toBeNull()
    expect(jest.mocked(getRepositories)).not.toHaveBeenCalled()
  })

  it('reports unlocked once the passphrase is given', async () => {
    startupState.setPepperState('needs-passphrase')
    expect((await fetchStatus()).body.locked).toBe(true)

    startupState.setPepperState('resolved')
    expect((await fetchStatus()).body.locked).toBe(false)
  })

  it('refuses an undeclared action, as every route does', async () => {
    const { status, body } = await fetchStatus('?action=zzz')
    expect(status).toBe(400)
    expect(body).toEqual({ error: 'Unknown action: zzz', availableActions: [] })
  })
})
