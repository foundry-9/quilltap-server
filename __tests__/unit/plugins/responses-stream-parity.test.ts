/**
 * The two Responses-API providers (OpenAI and Grok) stream, answer and ask
 * exactly as they did before they moved onto the plugin SDK
 * (refactor-4-17-first-party-plugins.md §7 Phase 10: "the Phase 8 and 9
 * parity tests extended to the batch").
 *
 * Every case in `__tests__/helpers/responses-stream-cases.ts` was sent through
 * each provider's `streamMessage` and `sendMessage` over a fake OpenAI client
 * before the move, and what the provider asked for (every `responses.create`
 * body, in order, so OpenAI's one retry without prompt-cache controls shows,
 * and the client: key, base URL, timeout, retries, user agent) and what it
 * gave the host (every stream chunk, in order, and the response, or the error
 * it threw) recorded in
 * `__tests__/fixtures/plugins/responses-stream/<provider>-<case>.json`. The
 * providers must give the same, compared after a JSON round trip (a key whose
 * value is `undefined` is the same as no key, to every reader of a chunk).
 *
 * One difference is intended, and it is the only one: a function call the
 * server answers with no name is dropped from every tool-call list the
 * provider hands the host (§8: "Streamed tool calls with no name are dropped
 * in every OpenAI-style provider"). Both providers kept it in the raw
 * response's `choices[0].message.tool_calls`, on the final stream chunk's
 * `rawResponse` and the send response's `raw`. The `nameless-tool-call` case
 * is compared with the recorded output less those calls, and nothing else:
 * the finish reasons stay as recorded. The last block says exactly that.
 *
 * Since then the OpenAI plugin names its address to the client itself
 * (`base-url.ts`), where it used to leave it to the SDK's default, the same
 * one: `fixture` writes that address into what was recorded without any.
 */

import fs from 'node:fs'
import path from 'node:path'

jest.mock('openai', () => {
  const OpenAI = jest.fn()
  return { __esModule: true, default: OpenAI, OpenAI }
})

import OpenAI from 'openai'
import type { TextProvider } from '@quilltap/plugin-sdk'
import { OpenAIProvider } from '@/plugins/dist/qtap-plugin-openai/provider'
import { GrokProvider } from '@/plugins/dist/qtap-plugin-grok/provider'
import { REPO_ROOT } from '../../helpers/source-tree'
import {
  DEFAULT_MODELS,
  RESPONSES_STREAM_CASES,
  RESPONSES_STREAM_PROVIDERS,
  providersFor,
  runResponsesStreamCase,
  type RecordedCase,
  type ResponsesClientSeen,
  type ResponsesCreateCall,
  type ResponsesStreamProvider,
} from '../../helpers/responses-stream-cases'
import { withThinkingBlocks } from '../../helpers/with-thinking-blocks'

const PROVIDERS: Readonly<Record<ResponsesStreamProvider, () => TextProvider>> = {
  openai: () => new OpenAIProvider() as unknown as TextProvider,
  grok: () => new GrokProvider() as unknown as TextProvider,
}

const FIXTURES = path.join(REPO_ROOT, '__tests__/fixtures/plugins/responses-stream')

interface Fixture extends RecordedCase {
  provider: ResponsesStreamProvider
  case: string
  model: string
}

function fixture(provider: ResponsesStreamProvider, name: string): Fixture {
  const recorded = JSON.parse(fs.readFileSync(path.join(FIXTURES, `${provider}-${name}.json`), 'utf-8')) as Fixture
  if (provider === 'openai') {
    for (const { client } of [recorded.stream, recorded.send]) if (client) client.baseURL ??= 'https://api.openai.com/v1'
  }
  return recorded
}

/** Make the fake client answer its next calls with `responders`; returns what it saw. */
function answer(responders: Array<() => unknown>): () => ResponsesClientSeen {
  const seen: ResponsesClientSeen = { clientOptions: undefined, calls: [] }
  const queue = [...responders]
  ;(OpenAI as unknown as jest.Mock).mockImplementation((clientOptions: Record<string, unknown>) => {
    seen.clientOptions = clientOptions
    return {
      responses: {
        create: jest.fn(async (body: Record<string, unknown>, requestOptions?: Record<string, unknown>) => {
          const call: ResponsesCreateCall = { body: JSON.parse(JSON.stringify(body)) }
          if (requestOptions !== undefined) call.requestOptions = requestOptions
          seen.calls.push(call)
          const next = queue.shift()
          if (!next) throw new Error('unexpected responses.create call')
          return next()
        }),
      },
      models: { list: jest.fn() },
    }
  })
  return () => seen
}

function modelFor(provider: ResponsesStreamProvider, name: string): string {
  return RESPONSES_STREAM_CASES[name].models?.[provider] ?? DEFAULT_MODELS[provider]
}

async function run(provider: ResponsesStreamProvider, name: string): Promise<RecordedCase> {
  return runResponsesStreamCase(PROVIDERS[provider](), modelFor(provider, name), RESPONSES_STREAM_CASES[name], answer)
}

type Call = { function?: { name?: string } }
const named = (calls: unknown): unknown =>
  Array.isArray(calls) ? (calls as Call[]).filter((call) => Boolean(call.function?.name)) : calls

function dropNamelessFromRaw(raw: Record<string, any> | undefined): void {
  const message = raw?.choices?.[0]?.message
  if (message?.tool_calls) message.tool_calls = named(message.tool_calls)
}

/** A recorded case less its nameless tool calls: the one intended difference. */
function withoutNamelessCalls(recorded: Fixture): RecordedCase {
  const copy = JSON.parse(JSON.stringify(recorded)) as Fixture
  for (const chunk of (copy.stream.chunks ?? []) as Array<Record<string, any>>) {
    if (chunk.toolCalls) chunk.toolCalls = named(chunk.toolCalls)
    dropNamelessFromRaw(chunk.rawResponse)
  }
  const response = copy.send.response as Record<string, any> | undefined
  if (response?.toolCalls) response.toolCalls = named(response.toolCalls)
  dropNamelessFromRaw(response?.raw)
  return { stream: copy.stream, send: copy.send }
}

const CASE_NAMES = Object.keys(RESPONSES_STREAM_CASES)

beforeEach(() => {
  jest.clearAllMocks()
})

describe('every case has a recorded fixture for every provider it names', () => {
  it('and no fixture without a case', () => {
    const expected = CASE_NAMES.flatMap((c) =>
      providersFor(RESPONSES_STREAM_CASES[c]).map((p) => `${p}-${c}.json`)
    ).sort()
    expect(fs.readdirSync(FIXTURES).sort()).toEqual(expected)
  })
})

describe.each(RESPONSES_STREAM_PROVIDERS.map((p) => [p]))('%s', (provider) => {
  const names = CASE_NAMES.filter(
    (c) => c !== 'nameless-tool-call' && providersFor(RESPONSES_STREAM_CASES[c]).includes(provider)
  )

  it.each(names.map((c) => [c]))('streams, answers and asks as recorded: %s', async (name) => {
    const recorded = fixture(provider, name)
    expect(recorded.model).toBe(modelFor(provider, name))
    expect(await run(provider, name)).toEqual({ stream: recorded.stream, send: recorded.send })
  })

  it('drops a tool call with no name, and changes nothing else (the intended difference)', async () => {
    const recorded = fixture(provider, 'nameless-tool-call')
    expect(recorded.model).toBe(modelFor(provider, 'nameless-tool-call'))
    expect(await run(provider, 'nameless-tool-call')).toEqual(withoutNamelessCalls(recorded))
  })

  it('sends and gives exactly as recorded when a tool-call turn carries thinking blocks (#548)', async () => {
    const recorded = fixture(provider, 'tool-call')
    const testCase = withThinkingBlocks(RESPONSES_STREAM_CASES['tool-call'])
    expect(await runResponsesStreamCase(PROVIDERS[provider](), modelFor(provider, 'tool-call'), testCase, answer)).toEqual({
      stream: recorded.stream,
      send: recorded.send,
    })
  })
})

/**
 * Faults kept in the recording so the move stayed behaviour-neutral, fixed
 * since (and the fixtures re-recorded with them). Each would fail on the
 * recorded behaviour.
 */
describe('responses fixes since the recording', () => {
  it('openai: a streamed turn\'s raw response carries the reply text from the output items (#541)', async () => {
    const { stream } = await run('openai', 'plain-text')
    const done = (stream.chunks as Array<Record<string, any>>).find((c) => c.done)
    expect(done?.rawResponse.choices[0].message.content).toBe('The ledger reads the ninth.')
  })

  it.each(RESPONSES_STREAM_PROVIDERS.map((p) => [p]))('%s: sends the caller\'s tool choice (#543)', async (provider) => {
    const { stream, send } = await run(provider, 'every-option')
    for (const side of [stream, send]) {
      expect((side.requests[0].body as Record<string, any>).tool_choice).toBe('required')
    }
  })

  it.each(RESPONSES_STREAM_PROVIDERS.flatMap((p) => [[p, 'refusal', 'I cannot help with that.'], [p, 'refusal-item', 'No.']]))(
    '%s: a refused turn carries the provider\'s own sentence beside an empty reply, streamed and not (#640): %s',
    async (provider, name, sentence) => {
      const { stream, send } = await run(provider as ResponsesStreamProvider, name)
      const done = (stream.chunks as Array<Record<string, any>>).find((c) => c.done)
      const sent = send.response as Record<string, any>
      for (const raw of [done?.rawResponse, sent.raw]) {
        expect(raw.choices[0].message).toMatchObject({ content: '', refusal: sentence })
        expect(raw.choices[0].finish_reason).toBe('refusal')
      }
      expect(sent.content).toBe('')
      expect((stream.chunks as Array<Record<string, any>>).every((c) => !c.content)).toBe(true)
    }
  )

  it.each(RESPONSES_STREAM_PROVIDERS.map((p) => [p]))('%s: an answered turn carries no refusal field (#640)', async (provider) => {
    const { send } = await run(provider, 'plain-text')
    expect((send.response as Record<string, any>).raw.choices[0].message).not.toHaveProperty('refusal')
  })

  it('grok: sends the response format and verbosity (#543)', async () => {
    const { stream, send } = await run('grok', 'every-option')
    for (const side of [stream, send]) {
      const text = (side.requests[0].body as Record<string, any>).text
      expect(text.format).toMatchObject({ type: 'json_schema', name: 'ledger', strict: false })
      expect(text.verbosity).toBe('low')
    }
    const { send: jsonObject } = await run('grok', 'every-option-non-reasoning')
    expect((jsonObject.requests[0].body as Record<string, any>).text).toEqual({ format: { type: 'json_object' } })
  })
})
