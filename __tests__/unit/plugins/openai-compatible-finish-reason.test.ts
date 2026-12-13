/**
 * @jest-environment node
 *
 * #540: every OpenAI-style provider's final stream chunk carries the finish
 * reason on `rawResponse`, where the host reads it (`extractFinishReason`),
 * so a text-only turn cut off at the token limit is flagged as cut off. Before
 * the fix the OpenAI-compatible plugin, which does not set
 * `completeFinalChunk`, put a `rawResponse` on the final chunk only when the
 * turn called a tool. Usage reporting stays as each provider has it.
 */

jest.mock('openai', () => {
  const OpenAI = jest.fn()
  return { __esModule: true, default: OpenAI, OpenAI }
})

import OpenAI from 'openai'
import type { StreamChunk, TextProvider } from '@quilltap/plugin-sdk'
import { DeepSeekProvider } from '@/plugins/dist/qtap-plugin-deepseek/provider'
import { NanoGPTProvider } from '@/plugins/dist/qtap-plugin-nanogpt/provider'
import { ZAIProvider } from '@/plugins/dist/qtap-plugin-z-ai/provider'
import { OpenAICompatibleEndpointProvider } from '@/plugins/dist/qtap-plugin-openai-compatible/provider'
import { extractFinishReason, isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'
import { DEFAULT_MODELS, OPENAI_STREAM_PROVIDERS, type OpenAIStreamProvider } from '../../helpers/openai-stream-cases'

const PROVIDERS: Readonly<Record<OpenAIStreamProvider, () => TextProvider>> = {
  'openai-compatible': () => new OpenAICompatibleEndpointProvider('http://localhost:8080/v1') as unknown as TextProvider,
  deepseek: () => new DeepSeekProvider() as unknown as TextProvider,
  nanogpt: () => new NanoGPTProvider() as unknown as TextProvider,
  'z-ai': () => new ZAIProvider() as unknown as TextProvider,
}

function chunk(delta: Record<string, unknown>, finish: string | null = null): Record<string, unknown> {
  return { id: 'chatcmpl-9', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] }
}

/** Make the fake client stream `chunks` to the next call. */
function streams(chunks: Array<Record<string, unknown>>): void {
  ;(OpenAI as unknown as jest.Mock).mockImplementation(() => ({
    chat: {
      completions: {
        create: jest.fn(async () =>
          (async function* () {
            for (const c of chunks) yield JSON.parse(JSON.stringify(c))
          })()
        ),
      },
    },
    models: { list: jest.fn() },
  }))
}

async function finalChunk(provider: OpenAIStreamProvider): Promise<StreamChunk> {
  const out: StreamChunk[] = []
  const params = {
    model: DEFAULT_MODELS[provider],
    messages: [{ role: 'user' as const, content: 'Tell me the whole history of the brass works.' }],
    maxTokens: 16,
  }
  for await (const c of PROVIDERS[provider]().streamMessage(params, 'sk-test-key')) out.push(c)
  const last = out[out.length - 1]
  expect(last.done).toBe(true)
  return last
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe.each(OPENAI_STREAM_PROVIDERS.map((p) => [p]))('%s', (provider) => {
  it('flags a text-only stream that ends at the token limit as cut off', async () => {
    streams([
      chunk({ role: 'assistant', content: 'The brass works opened in the spring of ' }),
      chunk({ content: 'the year the river' }, 'length'),
    ])
    const last = await finalChunk(provider)
    expect(last.toolCalls).toBeUndefined()
    const reason = extractFinishReason(last.rawResponse)
    expect(reason).toBe('length')
    expect(isTruncatedFinishReason(reason)).toBe(true)
  })

  it('reports a normal stop as not cut off', async () => {
    streams([chunk({ role: 'assistant', content: 'Done.' }), chunk({}, 'stop')])
    const last = await finalChunk(provider)
    const reason = extractFinishReason(last.rawResponse)
    expect(reason).toBe('stop')
    expect(isTruncatedFinishReason(reason)).toBe(false)
  })
})

describe('openai-compatible keeps its usage reporting', () => {
  it('reports no usage when the server sent none, and none inside rawResponse', async () => {
    streams([chunk({ role: 'assistant', content: 'Cut' }, 'length')])
    const last = await finalChunk('openai-compatible')
    expect(last.usage).toBeUndefined()
    expect(last.rawProviderUsage).toBeUndefined()
    expect(last.rawResponse).toEqual({
      choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
    })
  })
})
