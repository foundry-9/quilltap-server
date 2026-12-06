/**
 * @jest-environment node
 *
 * The gate the LLM logs repositories open with — the twin of
 * `mount-index-guard.test.ts`. A degraded logs database must refuse rather
 * than answer, and the two refusals are told apart so an operator knows
 * whether the file is damaged or was never opened.
 */

import { requireLLMLogsDb } from '@/lib/database/backends/sqlite/llm-logs-guard'
import {
  getRawLLMLogsDatabase,
  isLLMLogsDegraded,
} from '@/lib/database/backends/sqlite/llm-logs-client'

jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getRawLLMLogsDatabase: jest.fn(),
  isLLMLogsDegraded: jest.fn(),
}))

const mockGetRaw = jest.mocked(getRawLLMLogsDatabase)
const mockIsDegraded = jest.mocked(isLLMLogsDegraded)

describe('requireLLMLogsDb', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('hands back the raw connection when the logs database is healthy', () => {
    const db = { name: 'llm-logs' }
    mockIsDegraded.mockReturnValue(false)
    mockGetRaw.mockReturnValue(db as never)

    expect(requireLLMLogsDb()).toBe(db)
  })

  it('refuses while the logs database is degraded', () => {
    mockIsDegraded.mockReturnValue(true)
    mockGetRaw.mockReturnValue({ name: 'llm-logs' } as never)

    expect(() => requireLLMLogsDb()).toThrow('LLM logs database is in degraded mode')
  })

  it('checks degradation before reaching for the connection', () => {
    mockIsDegraded.mockReturnValue(true)

    expect(() => requireLLMLogsDb()).toThrow()
    expect(mockGetRaw).not.toHaveBeenCalled()
  })

  it('refuses when the logs database was never initialized', () => {
    mockIsDegraded.mockReturnValue(false)
    mockGetRaw.mockReturnValue(null as never)

    expect(() => requireLLMLogsDb()).toThrow('LLM logs database not initialized')
  })
})
