/**
 * @jest-environment node
 *
 * #620: image prompt length guidance comes from the image provider's plugin.
 * Prompt crafting used to read a host table that knew three provider names
 * (`OPENAI`, `GROK`, `GOOGLE_IMAGEN`), so every other image provider was told
 * "Target length: undefined" and its crafted prompt was cut at `undefined`.
 * The target is now the plugin's declared `maxPromptBytes` (read through the
 * provider catalogue, legacy names resolved), or a stated default when it
 * declares none; the story-background guidance is the lesser of 1,200 and
 * that limit, for every provider (Grok's 1,000 became 1,200).
 */

import {
  DEFAULT_IMAGE_PROMPT_TARGET_LENGTH,
  SCENE_PROMPT_GUIDANCE_LIMIT,
  imagePromptTargetLength,
  scenePromptGuidanceLength,
} from '@/lib/image-gen/prompt-length'
import { buildExpansionContext, preparePromptExpansion } from '@/lib/image-gen/prompt-expansion'
import { craftImagePrompt, craftStoryBackgroundPrompt } from '@/lib/memory/cheap-llm-tasks/image-scene-tasks'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { loadBundledProviderPlugins } from '../../../helpers/bundled-provider-plugins'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  executeCheapLLMTask: jest.fn(),
}))

const SELECTION = { provider: 'OPENAI', modelName: 'gpt-test', isLocal: false } as unknown as CheapLLMSelection

/** An invented image plugin declaring a short prompt limit. */
const shortPromptPlugin = {
  metadata: { providerName: 'INKWELL', displayName: 'Inkwell' },
  config: { requiresApiKey: true, requiresBaseUrl: false },
  image: {
    createProvider: () => ({}),
    getConstraints: () => ({ maxPromptBytes: 900 }),
  },
} as any

function lastUserMessage(): string {
  const calls = jest.mocked(executeCheapLLMTask).mock.calls
  const messages = calls[calls.length - 1][1] as Array<{ role: string; content: string }>
  return messages.find((m) => m.role === 'user')!.content
}

beforeAll(async () => {
  await providerRegistry.initialize([...loadBundledProviderPlugins().providers, shortPromptPlugin])
})

afterAll(async () => {
  await providerRegistry.initialize([])
})

beforeEach(() => {
  jest.mocked(executeCheapLLMTask).mockImplementation(
    async (_sel, _msgs, _uid, parse) => ({ success: true, result: (parse as (c: string) => unknown)('x'.repeat(10000)) }) as never,
  )
})

describe('the crafting target length', () => {
  it.each([
    // Declared by the plugin.
    ['GROK', 8000],
    ['Z_AI', 4000],
    ['INKWELL', 900],
    // Declared by no plugin: the default.
    ['OPENAI', DEFAULT_IMAGE_PROMPT_TARGET_LENGTH],
    ['GOOGLE', DEFAULT_IMAGE_PROMPT_TARGET_LENGTH],
    ['GOOGLE_IMAGEN', DEFAULT_IMAGE_PROMPT_TARGET_LENGTH],
    ['NANOGPT', DEFAULT_IMAGE_PROMPT_TARGET_LENGTH],
    ['OPENROUTER', DEFAULT_IMAGE_PROMPT_TARGET_LENGTH],
    // No installed plugin answers to it.
    ['NOT_INSTALLED', DEFAULT_IMAGE_PROMPT_TARGET_LENGTH],
  ])('tells prompt crafting for %s a real target length (%i)', async (provider, expected) => {
    expect(buildExpansionContext('a lighthouse at dusk', [], provider).targetLength).toBe(expected)
    expect((await preparePromptExpansion('a lighthouse at dusk', provider)).targetLength).toBe(expected)
    expect(imagePromptTargetLength(provider)).toBe(expected)
  })

  it('states the number to the crafter and cuts the crafted prompt at it', async () => {
    const context = buildExpansionContext('a lighthouse at dusk', [], 'NANOGPT')
    const result = await craftImagePrompt(
      { originalPrompt: context.originalPrompt, placeholders: [], targetLength: context.targetLength, provider: context.provider },
      SELECTION,
      'user-1',
    )
    expect(lastUserMessage()).toContain(`Target length: ${DEFAULT_IMAGE_PROMPT_TARGET_LENGTH} characters (for NANOGPT)`)
    expect(lastUserMessage()).not.toContain('undefined')
    expect(result.result?.length).toBe(DEFAULT_IMAGE_PROMPT_TARGET_LENGTH)
  })
})

describe('the story-background length guidance', () => {
  it.each([
    ['GROK', 1200],
    ['Z_AI', 1200],
    ['OPENAI', 1200],
    ['NANOGPT', 1200],
    ['INKWELL', 900],
  ])('asks the crafter for %s to stay under %i characters', async (provider, expected) => {
    expect(scenePromptGuidanceLength(provider)).toBe(expected)
    await craftStoryBackgroundPrompt(
      { sceneContext: 'a rainy harbour', characters: [], provider },
      SELECTION,
      'user-1',
    )
    expect(lastUserMessage()).toContain(`Keep the prompt under ${expected} characters.`)
    expect(lastUserMessage()).not.toContain('1000 characters')
  })

  it('caps the guidance at 1,200', () => {
    expect(SCENE_PROMPT_GUIDANCE_LIMIT).toBe(1200)
  })
})
