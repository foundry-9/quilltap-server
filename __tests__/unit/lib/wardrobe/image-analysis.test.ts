/**
 * Tests for the wardrobe-from-image vision prompt and its response parser.
 *
 * The parser is private, so it's driven end-to-end through
 * `analyzeImageForWardrobeItems` with the LLM provider mocked out — no
 * network, no vision model.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals'
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings'
import { providerRegistry } from '@/lib/plugins/provider-registry'

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

const mockSendMessage = jest.fn()
jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(async () => ({
    sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  })),
}))

jest.mock('@/lib/llm/connection-profile-utils', () => ({
  profileSupportsMimeType: jest.fn(() => true),
}))

jest.mock('@/lib/services/llm-logging.service', () => ({
  logLLMCall: jest.fn(() => Promise.resolve()),
}))

jest.mock('@/lib/llm/cheap-llm', () => ({
  profileParams: jest.fn(() => ({})),
}))

const mockShrink = jest.fn(async (args: { buffer: Buffer; mimeType: string }) => ({
  buffer: args.buffer,
  mimeType: args.mimeType,
  wasShrunk: false,
  originalSize: args.buffer.length,
  finalSize: args.buffer.length,
}))
jest.mock('@/lib/files/llm-image-budget', () => ({
  shrinkImageForLlmTransport: (...args: unknown[]) => mockShrink(...(args as [never])),
}))

const { analyzeImageForWardrobeItems } = require('@/lib/wardrobe/image-analysis') as {
  analyzeImageForWardrobeItems: typeof import('@/lib/wardrobe/image-analysis').analyzeImageForWardrobeItems
}

const PROFILE = {
  id: 'p1',
  provider: 'ANTHROPIC',
  modelName: 'claude-opus-5',
  apiKeyId: 'k1',
  baseUrl: null,
  isDefault: true,
}

const repos = {
  connections: {
    findById: jest.fn(async (): Promise<unknown> => null),
    findAll: jest.fn(async () => [PROFILE]),
    findApiKeyById: jest.fn(async () => ({ key_value: 'sk-test' })),
  },
}
jest.mocked(getRepositories).mockReturnValue(repos as never)
jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())

/** Run the real parser over a canned model answer. */
async function analyze(items: unknown): Promise<{ types: string[]; title: string }[]> {
  mockSendMessage.mockResolvedValue({ content: JSON.stringify({ items }) })
  const result = await analyzeImageForWardrobeItems(
    { image: 'AAAA', mimeType: 'image/png' },
    repos as never,
    'user-1',
  )
  return result.proposedItems as { types: string[]; title: string }[]
}

describe('wardrobe image analysis — the hair slot', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('keeps an item the model typed as "hair"', async () => {
    const items = await analyze([
      { title: 'Coiled Chignon', description: 'Low twisted knot, jet pins', types: ['hair'] },
    ])
    expect(items).toHaveLength(1)
    expect(items[0].types).toEqual(['hair'])
  })

  it('still defaults a genuinely unknown type to accessories', async () => {
    const items = await analyze([
      { title: 'Mystery Thing', description: 'Unclear', types: ['cloak'] },
    ])
    expect(items[0].types).toEqual(['accessories'])
  })

  it('sends a system prompt that names hair as a slot and rules out unstyled hair', async () => {
    await analyze([])
    const [request] = mockSendMessage.mock.calls[0] as [{ messages: { role: string; content: string }[] }]
    const system = request.messages.find((m) => m.role === 'system')!.content
    expect(system).toContain('"hair"')
    expect(system).toContain('Plain, loose, unstyled hair is NOT an item.')
    expect(system).toContain('- Valid types are ONLY: "top", "bottom", "footwear", "accessories", "hair"')
  })

  it('asks the user prompt for a deliberate hairstyle', async () => {
    await analyze([])
    const [request] = mockSendMessage.mock.calls[0] as [{ messages: { role: string; content: string }[] }]
    const user = request.messages.find((m) => m.role === 'user')!.content
    expect(user).toContain('deliberate hairstyle')
  })
})

describe('wardrobe image analysis — the proposed outfit', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  const TWO_ITEMS = [
    { title: 'Velvet Blazer', description: 'Deep green', types: ['top'] },
    { title: 'Oxford Brogues', description: 'Oxblood', types: ['footwear'] },
  ]

  async function analyzeRaw(payload: unknown) {
    mockSendMessage.mockResolvedValue({ content: JSON.stringify(payload) })
    return analyzeImageForWardrobeItems({ image: 'AAAA', mimeType: 'image/png' }, repos as never, 'user-1')
  }

  it('returns the named ensemble alongside the items', async () => {
    const result = await analyzeRaw({
      items: TWO_ITEMS,
      outfit: { title: '  Club Night Ensemble ', description: 'Sharp.', appropriateness: 'evening' },
    })
    expect(result.proposedItems).toHaveLength(2)
    expect(result.proposedOutfit).toEqual({
      title: 'Club Night Ensemble',
      description: 'Sharp.',
      appropriateness: 'evening',
    })
  })

  it('drops an outfit with no title rather than failing the analysis', async () => {
    const result = await analyzeRaw({ items: TWO_ITEMS, outfit: { description: 'Nameless' } })
    expect(result.proposedItems).toHaveLength(2)
    expect(result.proposedOutfit).toBeNull()
  })

  it('treats a missing outfit as none', async () => {
    const result = await analyzeRaw({ items: TWO_ITEMS })
    expect(result.proposedOutfit).toBeNull()
  })

  it('offers no outfit for a single piece', async () => {
    const result = await analyzeRaw({
      items: [TWO_ITEMS[0]],
      outfit: { title: 'Just a Blazer' },
    })
    expect(result.proposedOutfit).toBeNull()
  })

  it('asks the model to name the ensemble', async () => {
    await analyzeRaw({ items: [] })
    const [request] = mockSendMessage.mock.calls[0] as [{ messages: { role: string; content: string }[] }]
    const system = request.messages.find((m) => m.role === 'system')!.content
    expect(system).toContain('"outfit": {')
    expect(system).toContain('set "outfit" to null')
  })
})

/** The bundled Ollama plugin's attachment declaration, as the registry holds it. */
const OLLAMA_DECLARATION = {
  metadata: { providerName: 'OLLAMA', displayName: 'Ollama' },
  text: { attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [] } },
} as unknown as Parameters<typeof providerRegistry.initialize>[0][number]

describe('wardrobe image analysis — the shared vision path (bug 197)', () => {
  // What the bundled Ollama plugin declares: it sends no attachments. The
  // host's static copy of the declarations is gone (the provider catalogue),
  // so the plugin registry holds it here as it does in production.
  beforeAll(async () => {
    await providerRegistry.initialize([OLLAMA_DECLARATION])
  })
  afterAll(async () => {
    await providerRegistry.initialize([])
  })

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
    repos.connections.findById.mockResolvedValue(null)
  })

  it('sends the bytes shrunk for transport, not the upload', async () => {
    mockShrink.mockResolvedValueOnce({
      buffer: Buffer.from('small'),
      mimeType: 'image/webp',
      wasShrunk: true,
      originalSize: 3,
      finalSize: 5,
    })
    mockSendMessage.mockResolvedValue({
      content: JSON.stringify({ items: [{ title: 'Hat', description: 'A hat', types: ['accessories'] }] }),
      usage: { promptTokens: 2000, completionTokens: 50, totalTokens: 2050 },
    })
    await analyzeImageForWardrobeItems({ image: 'AAAA', mimeType: 'image/png' }, repos as never, 'user-1')

    expect(mockShrink).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'image/png', provider: 'ANTHROPIC' }))
    const [request] = mockSendMessage.mock.calls[0] as [{ messages: { role: string; attachments?: { data: string; mimeType: string }[] }[] }]
    const attachment = request.messages.find((m) => m.role === 'user')!.attachments![0]
    expect(attachment.mimeType).toBe('image/webp')
    expect(attachment.data).toBe(Buffer.from('small').toString('base64'))
  })

  it('refuses an answer the model gave without the image', async () => {
    // Billed for the text alone: the gateway dropped the picture (bug 116).
    mockSendMessage.mockResolvedValue({
      content: JSON.stringify({ items: [{ title: 'Invented Gown', description: 'x', types: ['top'] }] }),
      usage: { promptTokens: 40, completionTokens: 300, totalTokens: 340 },
    })
    await expect(
      analyzeImageForWardrobeItems({ image: 'AAAA', mimeType: 'image/png' }, repos as never, 'user-1'),
    ).rejects.toThrow(/without seeing the image/)
  })

  it.each([
    ['keeps', 'a very small', 64],
    ['refuses', 'a normal', 1024],
  ])('%s an answer billed for the text and a few tokens about %s picture (#1104)', async (verdict, _size, side) => {
    const bytes = Buffer.from('small')
    mockShrink.mockResolvedValueOnce({
      buffer: bytes,
      mimeType: 'image/png',
      wasShrunk: false,
      originalSize: bytes.length,
      finalSize: bytes.length,
      width: side,
      height: side,
    } as never)
    mockSendMessage.mockImplementationOnce(async (request: { messages: { content: string }[] }) => {
      const text = request.messages.map((m) => m.content).join('')
      const promptTokens = Math.ceil(text.length / 4) + 5
      return {
        content: JSON.stringify({ items: [{ title: 'Hat', description: 'A hat', types: ['accessories'] }] }),
        usage: { promptTokens, completionTokens: 50, totalTokens: promptTokens + 50 },
      }
    })

    const analysis = analyzeImageForWardrobeItems({ image: 'AAAA', mimeType: 'image/png' }, repos as never, 'user-1')
    if (verdict === 'keeps') await expect(analysis).resolves.toBeDefined()
    else await expect(analysis).rejects.toThrow(/without seeing the image/)
  })

  it('passes over a configured profile that cannot receive images', async () => {
    const textOnly = { ...PROFILE, id: 'p-text', provider: 'OLLAMA', modelName: 'llama3' }
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: 'p-text' } as never)
    repos.connections.findById.mockResolvedValue(textOnly)
    mockSendMessage.mockResolvedValue({ content: JSON.stringify({ items: [] }) })

    const result = await analyzeImageForWardrobeItems(
      { image: 'AAAA', mimeType: 'image/png' },
      repos as never,
      'user-1',
    )
    expect(result.provider).toBe('ANTHROPIC')
  })
})

describe('wardrobe image analysis — a profile chosen in the dialog', () => {
  const SECOND = { ...PROFILE, id: 'p2', provider: 'OPENAI', modelName: 'gpt-4o', isDefault: false }

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
    repos.connections.findById.mockResolvedValue(null)
    repos.connections.findAll.mockResolvedValue([PROFILE, SECOND])
    mockSendMessage.mockResolvedValue({ content: JSON.stringify({ items: [] }) })
  })

  afterAll(() => {
    repos.connections.findAll.mockResolvedValue([PROFILE])
  })

  it('reads the photograph with the chosen profile, not the auto-pick', async () => {
    const result = await analyzeImageForWardrobeItems(
      { image: 'AAAA', mimeType: 'image/png', profileId: 'p2' },
      repos as never,
      'user-1',
    )
    expect(result.provider).toBe('OPENAI')
    expect(result.model).toBe('gpt-4o')
  })

  it('refuses a chosen profile it cannot use rather than quietly picking another', async () => {
    await expect(
      analyzeImageForWardrobeItems(
        { image: 'AAAA', mimeType: 'image/png', profileId: 'not-mine' },
        repos as never,
        'user-1',
      ),
    ).rejects.toThrow(/chosen profile/)
    expect(mockSendMessage).not.toHaveBeenCalled()
  })
})

describe('wardrobe image analysis — every piece gets a portrait cue', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('keeps the cue the model wrote, cleaned', async () => {
    const items = (await analyze([
      { title: 'Duster', description: 'Brown leather', imagePrompt: '  **worn brown leather duster**. ', types: ['top'] },
    ])) as unknown as { imagePrompt: string }[]
    expect(items[0].imagePrompt).toBe('worn brown leather duster')
  })

  it('lets the title stand in when the model omits one', async () => {
    const items = (await analyze([
      { title: 'Velvet Opera Gloves', description: 'Elbow-length', types: ['accessories'] },
    ])) as unknown as { imagePrompt: string }[]
    expect(items[0].imagePrompt).toBe('Velvet Opera Gloves')
  })

  it('holds a long cue to 200 characters', async () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ')
    const items = (await analyze([
      { title: 'Gown', description: 'Long', imagePrompt: long, types: ['top', 'bottom'] },
    ])) as unknown as { imagePrompt: string }[]
    expect(items[0].imagePrompt.length).toBeLessThanOrEqual(200)
    expect(long.startsWith(items[0].imagePrompt)).toBe(true)
  })

  it('asks the model for an imagePrompt on every item', async () => {
    await analyze([])
    const [request] = mockSendMessage.mock.calls[0] as [{ messages: { role: string; content: string }[] }]
    const system = request.messages.find((m) => m.role === 'system')!.content
    expect(system).toContain('"imagePrompt"')
    expect(system).toContain('Every item MUST have a non-empty "imagePrompt" of at most 200 characters.')
  })
})
