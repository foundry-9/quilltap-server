/**
 * The OpenRouter text provider streams, answers and asks exactly as it did
 * before it moved onto the plugin SDK (refactor-4-17-first-party-plugins.md
 * §7 Phase 10: "the Phase 8 and 9 parity tests extended to the batch").
 *
 * Every case in `__tests__/helpers/openrouter-stream-cases.ts` was sent through
 * `OpenRouterProvider.streamMessage` and `sendMessage` over a fake `fetch`
 * before the move, and what the provider asked for (every fetch: URL, method,
 * headers, the JSON body, whether it carried an abort signal) and what it gave
 * the host (every stream chunk, in order, the response, or the error) recorded
 * in `__tests__/fixtures/plugins/openrouter-stream/<case>.json`. The stream
 * bodies are delivered in byte chunks cut mid-line and mid-character, with
 * keep-alive comments, a malformed `data:` line, `[DONE]` and odd framings
 * among them. The provider must give the same, compared after a JSON round
 * trip (a key whose value is `undefined` is the same as no key, to every
 * reader of a chunk).
 *
 * One difference is intended, and it is the only one: a tool call streamed or
 * answered with no function name is dropped (§8: "Streamed tool calls with no
 * name are dropped in every OpenAI-style provider"). The provider as recorded
 * kept it — in the final stream chunk's `rawResponse.choices[0].delta.toolCalls`
 * and in the send response's `raw.choices[0].message.tool_calls`. The
 * `nameless-tool-call` case is compared with the recorded output less those
 * calls (the finish reasons stay `tool_calls`, since the named call remains),
 * and the last block says exactly that.
 *
 * `error-mid-stream` was never sent through the old provider. Its fixture was
 * written by hand from OpenRouter's public error documentation.
 */

import fs from 'node:fs'
import path from 'node:path'

import type { TextProvider } from '@quilltap/plugin-sdk'
import { OpenRouterProvider } from '@/plugins/dist/qtap-plugin-openrouter/provider'
import { REPO_ROOT } from '../../helpers/source-tree'
import {
  DEFAULT_OPENROUTER_MODEL,
  OPENROUTER_STREAM_CASES,
  runOpenRouterStreamCase,
  type RecordedOpenRouterCase,
} from '../../helpers/openrouter-stream-cases'
import { withThinkingBlocks } from '../../helpers/with-thinking-blocks'

const FIXTURES = path.join(REPO_ROOT, '__tests__/fixtures/plugins/openrouter-stream')

interface Fixture extends RecordedOpenRouterCase {
  provider: 'openrouter'
  case: string
  model: string
}

function fixture(name: string): Fixture {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf-8')) as Fixture
}

async function run(name: string): Promise<RecordedOpenRouterCase> {
  return runOpenRouterStreamCase(new OpenRouterProvider() as unknown as TextProvider, OPENROUTER_STREAM_CASES[name])
}

type Call = { function?: { name?: string } }
const named = (calls: unknown): unknown =>
  Array.isArray(calls) ? (calls as Call[]).filter((call) => Boolean(call.function?.name)) : calls

/** A recorded case less its nameless tool calls: the one intended difference. */
function withoutNamelessCalls(recorded: Fixture): RecordedOpenRouterCase {
  const copy = JSON.parse(JSON.stringify(recorded)) as Fixture
  for (const chunk of (copy.stream.chunks ?? []) as Array<Record<string, any>>) {
    const delta = chunk.rawResponse?.choices?.[0]?.delta
    if (delta?.toolCalls) delta.toolCalls = named(delta.toolCalls)
  }
  const message = (copy.send.response as Record<string, any> | undefined)?.raw?.choices?.[0]?.message
  if (message?.tool_calls) message.tool_calls = named(message.tool_calls)
  return { stream: copy.stream, send: copy.send }
}

const CASE_NAMES = Object.keys(OPENROUTER_STREAM_CASES)

describe('every case has a recorded fixture', () => {
  it('and no fixture without a case', () => {
    expect(fs.readdirSync(FIXTURES).sort()).toEqual(CASE_NAMES.map((c) => `${c}.json`).sort())
  })
})

describe('openrouter', () => {
  it.each(CASE_NAMES.filter((c) => c !== 'nameless-tool-call').map((c) => [c]))(
    'streams, answers and asks as recorded: %s',
    async (name) => {
      const recorded = fixture(name)
      expect(recorded.case).toBe(name)
      expect(recorded.model).toBe(OPENROUTER_STREAM_CASES[name].model ?? DEFAULT_OPENROUTER_MODEL)
      expect(await run(name)).toEqual({ stream: recorded.stream, send: recorded.send })
    }
  )

  it('drops a tool call with no name, and changes nothing else (the intended difference)', async () => {
    const recorded = fixture('nameless-tool-call')
    expect(await run('nameless-tool-call')).toEqual(withoutNamelessCalls(recorded))
  })

  it.each([['tool-call'], ['claude-cache-tool-loop']])(
    'sends and gives exactly as recorded when a tool-call turn carries thinking blocks (#548): %s',
    async (name) => {
      const recorded = fixture(name)
      const testCase = withThinkingBlocks(OPENROUTER_STREAM_CASES[name])
      expect(await runOpenRouterStreamCase(new OpenRouterProvider() as unknown as TextProvider, testCase)).toEqual({
        stream: recorded.stream,
        send: recorded.send,
      })
    }
  )
})

/**
 * Faults kept in the recording so the move stayed behaviour-neutral, fixed
 * since (and the fixtures re-recorded with them). Each would fail on the
 * recorded behaviour.
 */
describe('openrouter fixes since the recording', () => {
  it('reads data: lines with no space and a last line with no newline (#551)', async () => {
    const { stream } = await run('sse-framing')
    const chunks = stream.chunks as Array<Record<string, any>>
    expect(chunks.filter((c) => !c.done).map((c) => c.content).join('')).toBe('One, two (no space), three, four.')
    const done = chunks.find((c) => c.done)
    expect(done?.usage).toEqual({ promptTokens: 120, completionTokens: 30, totalTokens: 150 })
  })

  it('reports a refusal on a non-streamed reply as finishReason refusal (#552)', async () => {
    const { send } = await run('refusal')
    expect((send.response as Record<string, any>).finishReason).toBe('refusal')
  })

  it('reads reasoning_details on a non-streamed reply (#552)', async () => {
    const { send } = await run('reasoning-details')
    expect((send.response as Record<string, any>).reasoningContent).toBe('The seal.')
  })

  it('claims no finish reason on a non-streamed reply that gave none (#1091)', async () => {
    const { send } = await run('finish-length')
    expect((send.response as Record<string, any>).finishReason).toBeNull()
  })

  it('sends the caller\'s tool choice, not always auto (#553)', async () => {
    const { stream, send } = await run('request-options')
    expect(OPENROUTER_STREAM_CASES['request-options'].params.toolChoice).toBe('required')
    for (const side of [stream, send]) {
      expect((side.requests[0].body as Record<string, any>).tool_choice).toBe('required')
    }
  })
})
