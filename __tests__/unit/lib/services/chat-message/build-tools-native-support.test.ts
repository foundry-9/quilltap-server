/**
 * `buildTools` asks `checkModelSupportsTools` with everything the turn-time
 * decision needs (#513): the profile's base URL and Tool format, and the
 * decrypted key when the surface has one, so the provider's live catalog can
 * be read.
 */

import { buildTools } from '@/lib/services/chat-message/streaming.service'
import { checkModelSupportsTools } from '@/lib/tools'
import { createLLMProvider } from '@/lib/llm'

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

const PROFILE = {
  id: 'profile-1',
  provider: 'OLLAMA',
  modelName: 'qwen-mini:latest',
  baseUrl: 'http://localhost:11434',
  pseudoToolMode: 'auto',
  // No tools: buildTools returns straight after the native-tool decision.
  allowToolUse: false,
}

describe('buildTools: the native-tool decision', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(createLLMProvider).mockResolvedValue({ supportsWebSearch: false } as never)
    jest.mocked(checkModelSupportsTools).mockResolvedValue(false)
  })

  it('passes the base URL, the Tool format and the key', async () => {
    const built = await buildTools({ connectionProfile: PROFILE as never, userId: 'user-1', apiKey: 'sk-test' })

    expect(checkModelSupportsTools).toHaveBeenCalledWith('OLLAMA', 'qwen-mini:latest', 'user-1', {
      baseUrl: 'http://localhost:11434',
      apiKey: 'sk-test',
      pseudoToolMode: 'auto',
    })
    expect(built.modelSupportsNativeTools).toBe(false)
  })

  it('a surface without the key passes none', async () => {
    await buildTools({ connectionProfile: PROFILE as never, userId: 'user-1' })

    expect(jest.mocked(checkModelSupportsTools).mock.calls[0][3]).toEqual({
      baseUrl: 'http://localhost:11434',
      apiKey: undefined,
      pseudoToolMode: 'auto',
    })
  })
})
