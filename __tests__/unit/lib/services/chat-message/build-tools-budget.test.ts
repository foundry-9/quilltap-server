/**
 * `buildTools` cuts a slate to the model's tool budget (#770): the schemas
 * sent, the offer the executor permits and the names reported as left out all
 * describe the same slate.
 */

import { buildTools } from '@/lib/services/chat-message/streaming.service'
import { buildToolsForProvider, checkModelSupportsTools } from '@/lib/tools'
import { createLLMProvider } from '@/lib/llm'
import { countToolSchemaTokens } from '@/lib/tokens/token-counter'
import { getRecommendedContextAllocation } from '@/lib/llm/model-context-data'

jest.mock('@/lib/logging/create-logger', () => {
  const logger = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() })
  return { createServiceLogger: jest.fn(logger), createLogger: jest.fn(logger) }
})

jest.mock('@/lib/tools', () => ({
  buildToolsForProvider: jest.fn(),
  checkModelSupportsTools: jest.fn(),
}))

jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(),
}))

jest.mock('@/lib/plugins/tool-configs', () => ({
  loadSavedToolConfigs: jest.fn(async () => new Map()),
}))

jest.mock('@/lib/plugins/tool-registry', () => ({
  toolRegistry: {
    getToolEffects: jest.fn(async () => new Map()),
    getAllPlugins: jest.fn(() => []),
  },
}))

function tool(name: string) {
  return {
    type: 'function',
    function: { name, description: 'x'.repeat(1400), parameters: { type: 'object', properties: {} } },
  }
}

// A slate like the one the issue measured: far more than a small window holds.
const SLATE = [
  tool('doc_write_file'),
  tool('rng'),
  tool('whisper'),
  ...Array.from({ length: 33 }, (_, i) => tool(`plugin_${i}`)),
]

function profile(over: Record<string, unknown> = {}) {
  return {
    id: 'profile-1',
    provider: 'OLLAMA',
    modelName: 'some-unknown-9b',
    baseUrl: 'http://localhost:11434',
    pseudoToolMode: 'auto',
    allowToolUse: true,
    maxContext: 8192,
    ...over,
  }
}

const names = (tools: unknown[]) => tools.map(t => (t as { function: { name: string } }).function.name)

describe('buildTools: the tool budget', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(createLLMProvider).mockResolvedValue({ supportsWebSearch: false } as never)
    jest.mocked(checkModelSupportsTools).mockResolvedValue(true)
    jest.mocked(buildToolsForProvider).mockResolvedValue([...SLATE])
  })

  it('cuts the slate of a small model to its tool budget, most important first', async () => {
    const built = await buildTools({ connectionProfile: profile() as never, userId: 'user-1' })
    const { toolSchemas, safeInputLimit } = getRecommendedContextAllocation('OLLAMA', 'some-unknown-9b', { maxContext: 8192 })

    expect(countToolSchemaTokens(SLATE, 'OLLAMA')).toBeGreaterThan(safeInputLimit)
    expect(countToolSchemaTokens(built.tools, 'OLLAMA')).toBeLessThanOrEqual(toolSchemas)
    expect(names(built.tools).slice(0, 2)).toEqual(['rng', 'whisper'])
    expect(built.withheldForBudget).toContain('doc_write_file')
    expect(built.tools.length + built.withheldForBudget.length).toBe(SLATE.length)
  })

  it('offers only what it sends, so a call to a tool left out is refused', async () => {
    const built = await buildTools({ connectionProfile: profile() as never, userId: 'user-1' })
    expect(built.offer.kind).toBe('offered')
    const offered = built.offer.kind === 'offered' ? [...built.offer.names].sort() : []
    expect(offered).toEqual(names(built.tools).sort())
  })

  it('leaves the slate of a large model alone', async () => {
    const built = await buildTools({ connectionProfile: profile({ maxContext: 200000 }) as never, userId: 'user-1' })
    expect(built.tools).toHaveLength(SLATE.length)
    expect(built.withheldForBudget).toEqual([])
  })

  it('does not cut a slate that travels as text: no schemas are sent', async () => {
    const built = await buildTools({
      connectionProfile: profile({ pseudoToolMode: 'simple-json' }) as never,
      userId: 'user-1',
    })
    expect(built.tools).toHaveLength(SLATE.length)
    expect(built.withheldForBudget).toEqual([])
  })

  it('sends no tools on a budget of nothing', async () => {
    const built = await buildTools({ connectionProfile: profile() as never, userId: 'user-1', toolBudgetTokens: 0 })
    expect(built.tools).toEqual([])
    expect(built.withheldForBudget).toHaveLength(SLATE.length)
    expect(built.offer.kind === 'offered' ? built.offer.names.size : -1).toBe(0)
  })
})
