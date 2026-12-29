/**
 * The Almanack's server collector: where the server listens, the state of its
 * job child, the open browser connections and the SQLite library.
 *
 * Each fact comes from the door that decided it, so the tests replace those
 * doors and check the collector reports what they say, and that it asks
 * `resolveBindAddress` about the same two variables `server/main.ts` does.
 */

import { collectServerInfo, emptyServerInfo } from '@/lib/tools/almanack/phase1-server'

// Uses global jest (not @jest/globals) for proper SWC mock hoisting

jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}))

const mockResolveListeningPort = jest.fn()
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  resolveListeningPort: () => mockResolveListeningPort(),
}))

const mockGetProcessorStatus = jest.fn()
jest.mock('@/lib/background-jobs/processor', () => ({
  getProcessorStatus: () => mockGetProcessorStatus(),
}))

const mockRealtimeListenerCount = jest.fn()
jest.mock('@/lib/realtime/bus', () => ({
  realtimeListenerCount: () => mockRealtimeListenerCount(),
}))

const mockHeldLoopRecord = jest.fn()
jest.mock('@/lib/process/event-loop-delay', () => ({
  heldLoopRecord: () => mockHeldLoopRecord(),
}))

const mockMainRow = jest.fn()
jest.mock('@/lib/tools/almanack/db', () => ({
  mainRow: (...args: unknown[]) => mockMainRow(...args),
}))

const ENV_KEYS = ['QUILLTAP_HOST', 'HOSTNAME'] as const
const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  jest.clearAllMocks()
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
  mockResolveListeningPort.mockReturnValue(3000)
  mockGetProcessorStatus.mockReturnValue({
    running: true,
    processing: false,
    inFlight: 0,
    childCrashed: false,
  })
  mockRealtimeListenerCount.mockReturnValue(0)
  mockHeldLoopRecord.mockReturnValue({ measured: true, longest: null, longestWait: null })
  mockMainRow.mockResolvedValue({ version: '3.50.4' })
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('collectServerInfo', () => {
  it('reports the loopback default when no address is configured', async () => {
    const info = await collectServerInfo()
    expect(info.bindAddress).toBe('127.0.0.1')
    expect(info.bindSource).toBe('default')
    expect(info.loopbackOnly).toBe(true)
    expect(info.port).toBe(3000)
  })

  it('reports an address set by QUILLTAP_HOST as reachable from the network', async () => {
    process.env.QUILLTAP_HOST = '0.0.0.0'
    const info = await collectServerInfo()
    expect(info.bindAddress).toBe('0.0.0.0')
    expect(info.bindSource).toBe('QUILLTAP_HOST')
    expect(info.loopbackOnly).toBe(false)
  })

  it('ignores a HOSTNAME that is a machine name, as the server does', async () => {
    // Docker sets HOSTNAME to the container id; it is not a bind address.
    process.env.HOSTNAME = '3f2a9c1b7d44'
    const info = await collectServerInfo()
    expect(info.bindAddress).toBe('127.0.0.1')
    expect(info.bindSource).toBe('default')
  })

  it('reports no port when PORT is not one', async () => {
    mockResolveListeningPort.mockReturnValue(undefined)
    expect((await collectServerInfo()).port).toBeNull()
  })

  it('carries the job child state, the open connections and the SQLite version', async () => {
    mockGetProcessorStatus.mockReturnValue({
      running: false,
      processing: false,
      inFlight: 0,
      childCrashed: true,
    })
    mockRealtimeListenerCount.mockReturnValue(4)
    const info = await collectServerInfo()
    expect(info.jobChild).toEqual({ running: false, crashed: true, inFlight: 0 })
    expect(info.liveConnections).toBe(4)
    expect(info.sqliteVersion).toBe('3.50.4')
  })

  it('carries the longest hold of the event loop', async () => {
    const record = {
      measured: true,
      longest: { heldMs: 640, cpuMs: 610, operations: ['POST /api/v1/ui/search'], at: '2026-07-28T10:15:00.000Z' },
      longestWait: { heldMs: 40_000, cpuMs: 12, operations: [], at: '2026-07-28T11:15:00.000Z' },
    }
    mockHeldLoopRecord.mockReturnValue(record)
    expect((await collectServerInfo()).heldLoop).toEqual(record)
  })

  it('reports an unknown SQLite version when the query fails', async () => {
    mockMainRow.mockResolvedValue(null)
    expect((await collectServerInfo()).sqliteVersion).toBeNull()
  })
})

describe('emptyServerInfo', () => {
  it('is a loopback server with nothing known about it', () => {
    expect(emptyServerInfo()).toEqual({
      bindAddress: '127.0.0.1',
      bindSource: 'default',
      loopbackOnly: true,
      port: null,
      jobChild: { running: false, crashed: false, inFlight: 0 },
      liveConnections: 0,
      sqliteVersion: null,
      heldLoop: { measured: false, longest: null, longestWait: null },
    })
  })
})
