/**
 * @jest-environment node
 *
 * The four OpenAI-style providers of batch D stream, answer and ask exactly
 * as they did before they shared one stream loop
 * (refactor-4-17-first-party-plugins.md §5.7, §7 Phase 9).
 *
 * Every case in `__tests__/helpers/openai-stream-cases.ts` was sent through
 * each provider's `streamMessage` and `sendMessage` over a fake OpenAI client
 * before the move, and what the provider asked for (the body, the budget, the
 * client) and what it gave the host (every stream chunk, in order, and the
 * response) recorded in
 * `__tests__/fixtures/plugins/openai-stream/<provider>-<case>.json`. The
 * providers must give the same, compared after a JSON round trip (a key whose
 * value is `undefined` is the same as no key, to every reader of a chunk).
 *
 * One difference is intended, and it is the only one: a tool call streamed or
 * answered with no function name is dropped by every provider (§8: "Streamed
 * tool calls with no name are dropped in every OpenAI-style provider"). The
 * base class already dropped it; DeepSeek, NanoGPT (streaming) and Z.AI kept
 * it. The `nameless-tool-call` case is compared with the recorded output less
 * those calls, and the last block says exactly that.
 */

import fs from 'node:fs'
import path from 'node:path'

jest.mock('openai', () => {
  const OpenAI = jest.fn()
  return { __esModule: true, default: OpenAI, OpenAI }
})

import OpenAI from 'openai'
import type { TextProvider } from '@quilltap/plugin-sdk'
import { DeepSeekProvider } from '@/plugins/dist/qtap-plugin-deepseek/provider'
import { NanoGPTProvider } from '@/plugins/dist/qtap-plugin-nanogpt/provider'
import { ZAIProvider } from '@/plugins/dist/qtap-plugin-z-ai/provider'
import { OpenAICompatibleEndpointProvider } from '@/plugins/dist/qtap-plugin-openai-compatible/provider'
import { REPO_ROOT } from '../../helpers/source-tree'
import {
  DEFAULT_MODELS,
  OPENAI_STREAM_CASES,
  OPENAI_STREAM_PROVIDERS,
  runOpenAIStreamCase,
  type OpenAIClientCall,
  type OpenAIStreamProvider,
  type RecordedCase,
} from '../../helpers/openai-stream-cases'
import { withThinkingBlocks } from '../../helpers/with-thinking-blocks'

const PROVIDERS: Readonly<Record<OpenAIStreamProvider, () => TextProvider>> = {
  'openai-compatible': () => new OpenAICompatibleEndpointProvider('http://localhost:8080/v1') as unknown as TextProvider,
  deepseek: () => new DeepSeekProvider() as unknown as TextProvider,
  nanogpt: () => new NanoGPTProvider() as unknown as TextProvider,
  'z-ai': () => new ZAIProvider() as unknown as TextProvider,
}

const FIXTURES = path.join(REPO_ROOT, '__tests__/fixtures/plugins/openai-stream')

interface Fixture extends RecordedCase {
  provider: OpenAIStreamProvider
  case: string
  model: string
}

function fixture(provider: OpenAIStreamProvider, name: string): Fixture {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${provider}-${name}.json`), 'utf-8')) as Fixture
}

/** Make the fake client answer the next call with `response`; returns what it saw. */
function answer(response: () => unknown): () => OpenAIClientCall | undefined {
  let seen: OpenAIClientCall | undefined
  ;(OpenAI as unknown as jest.Mock).mockImplementation((clientOptions: Record<string, unknown>) => ({
    chat: {
      completions: {
        create: jest.fn(async (body: Record<string, unknown>, requestOptions?: Record<string, unknown>) => {
          seen = { clientOptions, body: JSON.parse(JSON.stringify(body)), requestOptions }
          return response()
        }),
      },
    },
    models: { list: jest.fn() },
  }))
  return () => seen
}

async function run(provider: OpenAIStreamProvider, name: string): Promise<RecordedCase> {
  const testCase = OPENAI_STREAM_CASES[name]
  return runOpenAIStreamCase(PROVIDERS[provider](), testCase.models?.[provider] ?? DEFAULT_MODELS[provider], testCase, answer)
}

type Call = { function?: { name?: string } }
const named = (calls: unknown): unknown =>
  Array.isArray(calls) ? (calls as Call[]).filter((call) => Boolean(call.function?.name)) : calls

/** A recorded case less its nameless tool calls: the one intended difference. */
function withoutNamelessCalls(recorded: Fixture): RecordedCase {
  const copy = JSON.parse(JSON.stringify(recorded)) as Fixture
  for (const chunk of (copy.stream.chunks ?? []) as Array<Record<string, any>>) {
    if (chunk.toolCalls) chunk.toolCalls = named(chunk.toolCalls)
    const message = chunk.rawResponse?.choices?.[0]?.message
    if (message?.tool_calls) message.tool_calls = named(message.tool_calls)
  }
  const response = copy.send.response as Record<string, any> | undefined
  if (response?.toolCalls) response.toolCalls = named(response.toolCalls)
  return { stream: copy.stream, send: copy.send }
}

const CASE_NAMES = Object.keys(OPENAI_STREAM_CASES)

beforeEach(() => {
  jest.clearAllMocks()
})

describe('every case has a recorded fixture for every provider', () => {
  it('and no fixture without a case', () => {
    const expected = OPENAI_STREAM_PROVIDERS.flatMap((p) => CASE_NAMES.map((c) => `${p}-${c}.json`)).sort()
    expect(fs.readdirSync(FIXTURES).sort()).toEqual(expected)
  })
})

describe.each(OPENAI_STREAM_PROVIDERS.map((p) => [p]))('%s', (provider) => {
  it.each(CASE_NAMES.filter((c) => c !== 'nameless-tool-call').map((c) => [c]))(
    'streams, answers and asks as recorded: %s',
    async (name) => {
      const recorded = fixture(provider, name)
      expect(recorded.model).toBe(OPENAI_STREAM_CASES[name].models?.[provider] ?? DEFAULT_MODELS[provider])
      expect(await run(provider, name)).toEqual({ stream: recorded.stream, send: recorded.send })
    }
  )

  it('drops a tool call with no name, and changes nothing else (the intended difference)', async () => {
    const recorded = fixture(provider, 'nameless-tool-call')
    expect(await run(provider, 'nameless-tool-call')).toEqual(withoutNamelessCalls(recorded))
  })

  it('sends and gives exactly as recorded when a tool-call turn carries thinking blocks (#548)', async () => {
    const recorded = fixture(provider, 'tool-call')
    const testCase = withThinkingBlocks(OPENAI_STREAM_CASES['tool-call'])
    const model = testCase.models?.[provider] ?? DEFAULT_MODELS[provider]
    expect(await runOpenAIStreamCase(PROVIDERS[provider](), model, testCase, answer)).toEqual({
      stream: recorded.stream,
      send: recorded.send,
    })
  })
})
