/**
 * The Almanack's wire records, collected through the real LLM-logs repository
 * over an in-memory SQLite database.
 *
 * - An unreadable logs database is reported as unreadable (#946): every read
 *   of it fails soft, which used to pass for an empty database from before the
 *   per-row profile columns.
 * - A query that fails in a database that can still be counted is reported as
 *   failed, not as zero or an empty table (#1029).
 * - Each model a profile has used gets its own median latency (#947).
 */

// NOTE: no `@jest/globals` import — it breaks jest.mock hoisting in this repo.

import path from 'path'
import type { Database as DatabaseType } from 'better-sqlite3'

jest.mock('@/lib/logger', () => {
  const mock: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

let mockDb: DatabaseType | null = null
let mockDegraded = false
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getRawLLMLogsDatabase: () => mockDb,
  isLLMLogsDegraded: () => mockDegraded,
}))

const mockRepos: Record<string, unknown> = {}
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => mockRepos }))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn(async () => ({})) }))

const PROFILE = '99999999-9999-4999-8999-999999999999'
const IMAGE_PROFILE = '88888888-8888-4888-8888-888888888888'
jest.mock('@/lib/tools/almanack/db', () => ({
  ...jest.requireActual('@/lib/tools/almanack/db'),
  mainRows: jest.fn(async (_sql: string, _params: unknown[], context: string) =>
    context === 'wire.imageProfileNames'
      ? [{ id: '88888888-8888-4888-8888-888888888888', name: 'The Paintbox' }]
      : [{ id: '99999999-9999-4999-8999-999999999999', name: 'The Parlour', provider: 'openai', modelName: 'new-model' }],
  ),
}))

import { getInstanceSettings } from '@/lib/instance-settings'
import { readError } from '../../../../helpers/sqlite-fault'
import { LLMLogsRepository } from '@/lib/database/repositories/llm-logs.repository'
import { LogEntriesRepository } from '@/lib/database/repositories/log-entries.repository'
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function'
import { collectWireRecords, emptyWireRecords } from '@/lib/tools/almanack/phase6-wire-records'

// The real binding by absolute path (the jest moduleNameMapper mocks the bare name).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

let llmLogs: LLMLogsRepository

const call = (overrides: Record<string, unknown>) =>
  llmLogs.create({
    type: 'CHAT_MESSAGE',
    provider: 'openai',
    modelName: 'new-model',
    request: { messageCount: 1, messages: [], temperature: null, maxTokens: null, toolCount: 0 },
    response: { content: 'Hello', contentLength: 5, error: null },
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    ...overrides,
  } as never)

beforeEach(() => {
  mockDb = new Database(':memory:')
  registerTextCodecFunction(mockDb!)
  mockDegraded = false
  llmLogs = new LLMLogsRepository()
  mockRepos.llmLogs = llmLogs
  mockRepos.logEntries = new LogEntriesRepository()
})

afterEach(() => {
  mockDb?.close()
  mockDb = null
})

describe('collectWireRecords: is the database readable', () => {
  it('is available when it can be read, empty or not', async () => {
    await expect(collectWireRecords('user-1')).resolves.toMatchObject({ available: true, totalEntries: 0 })
    await call({ connectionProfileId: PROFILE })
    await expect(collectWireRecords('user-1')).resolves.toMatchObject({ available: true, totalEntries: 1, exactProfileAttribution: true })
  })

  it('is not available when it is degraded, and keeps the lifetime counters', async () => {
    mockDegraded = true
    const records = await collectWireRecords('user-1')
    expect(records.available).toBe(false)
    expect(records.connectionProfileLifetime.map((row) => row.name)).toEqual(['The Parlour'])
  })

  it('is not available when it never opened', async () => {
    mockDb!.close()
    mockDb = null
    await expect(collectWireRecords('user-1')).resolves.toMatchObject({ available: false })
  })

  it('is not available when its table cannot be read', async () => {
    await call({})
    mockDb!.exec('DROP TABLE llm_logs')
    await expect(collectWireRecords('user-1')).resolves.toMatchObject({ available: false })
  })

  it('gives no default for logging settings that cannot be read, and keeps the figures (S1.P15)', async () => {
    jest.mocked(getInstanceSettings).mockRejectedValueOnce(readError('instance_settings'))
    await expect(collectWireRecords('user-1')).resolves.toMatchObject({ available: true, loggingEnabled: null, retentionDays: null })
  })

  it('is not available when the collector failed', () => {
    expect(emptyWireRecords().available).toBe(false)
  })
})

describe('collectWireRecords: one query fails', () => {
  const breakRow = async (column: 'usage' | 'cacheUsage', overrides: Record<string, unknown> = {}) => {
    await call({ connectionProfileId: PROFILE, durationMs: 1000 })
    const broken = await call({ connectionProfileId: PROFILE, durationMs: 1000, ...overrides })
    mockDb!.prepare(`UPDATE llm_logs SET "${column}" = 'not json' WHERE id = ?`).run(broken.id)
  }
  /** Make every statement whose SQL contains `text` fail. */
  const failStatements = (text: string) => {
    const prepare = mockDb!.prepare.bind(mockDb!)
    jest.spyOn(mockDb!, 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes(text)) throw new Error('database disk image is malformed')
      return prepare(sql)
    }) as never)
  }

  it('marks what reads a malformed usage value, and keeps the rest', async () => {
    await breakRow('usage')
    await expect(collectWireRecords('user-1')).resolves.toMatchObject({
      available: true,
      totalEntries: 2,
      logEntries: 0,
      exactProfileAttribution: true,
      tokenUsage: null,
      byType: null,
      connectionProfileWindow: null,
      connectionMediansRead: true,
      // The broken row is neither an image call nor one with cache data.
      imageProfileWindow: [],
      cacheByProvider: [],
      cacheByProfile: [],
    })
  })

  it('marks only the cache tables when only a cacheUsage value is malformed', async () => {
    await breakRow('cacheUsage')
    const records = await collectWireRecords('user-1')
    expect(records).toMatchObject({ cacheByProvider: null, cacheByProfile: null, tokenUsage: { totalTokens: 30 } })
    expect(records.byType).toHaveLength(1)
    expect(records.connectionProfileWindow).toHaveLength(1)
  })

  it('does not take a failed column check for a database without the columns', async () => {
    await call({ connectionProfileId: PROFILE })
    failStatements('PRAGMA table_info')
    const records = await collectWireRecords('user-1')
    expect(records).toMatchObject({ exactProfileAttribution: null, cacheByProfile: null, cacheByProvider: [] })
    expect(records.connectionProfileWindow!.map((row) => row.label)).toEqual(['openai/new-model'])
  })

  it('keeps a table whose medians alone failed', async () => {
    await call({ connectionProfileId: PROFILE, durationMs: 1000 })
    failStatements('ROW_NUMBER()')
    const records = await collectWireRecords('user-1')
    expect(records).toMatchObject({ connectionMediansRead: false, imageMediansRead: false, imageProfileWindow: [] })
    expect(records.connectionProfileWindow).toEqual([expect.objectContaining({ avgDurationMs: 1000, medianDurationMs: null })])
  })

  it('marks the line count of the Log when it fails', async () => {
    failStatements('FROM log_entries')
    await expect(collectWireRecords('user-1')).resolves.toMatchObject({ available: true, logEntries: null, byType: [] })
  })

  it('reports an empty database as empty', async () => {
    await llmLogs.count({}) // creates the table, as the start-up check does
    await expect(collectWireRecords('user-1')).resolves.toMatchObject({
      available: true,
      totalEntries: 0,
      logEntries: 0,
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      exactProfileAttribution: true,
      byType: [],
      connectionProfileWindow: [],
      connectionMediansRead: true,
      imageProfileWindow: [],
      imageMediansRead: true,
      cacheByProvider: [],
      cacheByProfile: [],
    })
  })
})

describe('collectWireRecords: median latency', () => {
  it('gives each model of a profile its own median', async () => {
    for (const durationMs of [1000, 1000]) await call({ connectionProfileId: PROFILE, modelName: 'old-model', durationMs })
    for (const durationMs of [9000, 9000, 9000]) await call({ connectionProfileId: PROFILE, durationMs })

    const { connectionProfileWindow } = await collectWireRecords('user-1')
    expect(connectionProfileWindow!.map((row) => [row.label, row.modelName, row.avgDurationMs, row.medianDurationMs])).toEqual([
      ['The Parlour', 'new-model', 9000, 9000],
      ['The Parlour', 'old-model', 1000, 1000],
    ])
  })

  it('takes an image profile\'s median over the calls its average covers', async () => {
    await call({ type: 'IMAGE_GENERATION', imageProfileId: IMAGE_PROFILE, durationMs: 2000 })
    for (const durationMs of [7000, 7000]) await call({ type: 'IMAGE_PROMPT_CRAFTING', imageProfileId: IMAGE_PROFILE, durationMs })

    const { imageProfileWindow } = await collectWireRecords('user-1')
    expect(imageProfileWindow).toEqual([
      expect.objectContaining({ label: 'The Paintbox', avgDurationMs: 2000, medianDurationMs: 2000 }),
    ])
  })
})
