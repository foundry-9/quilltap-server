/**
 * @jest-environment node
 *
 * The Anthropic provider streams, answers and asks exactly as it did before
 * it moved onto the plugin SDK (refactor-4-17-first-party-plugins.md §7
 * Phase 10: "the Phase 8 and 9 parity tests extended to the batch").
 *
 * Every case in `__tests__/helpers/anthropic-stream-cases.ts` was sent through
 * the provider's `streamMessage` and then `sendMessage` over a fake Anthropic
 * client before the move, and what the provider asked for (every client it
 * built — key, budget, User-Agent — and every `messages.create` body and
 * `models.retrieve` model, in order) and what it gave the host (every stream
 * chunk, in order, and the response, or the error) recorded in
 * `__tests__/fixtures/plugins/anthropic-stream/<case>.json`. The provider must
 * give the same, compared after a JSON round trip (a key whose value is
 * `undefined` is the same as no key, to every reader of a chunk).
 *
 * No difference is intended: every case must match exactly.
 *
 * The provider caches each model's thinking capabilities for the life of the
 * process, so the stream half of a thinking case asks the Models API and the
 * send half reads the cache (unless the lookup failed, which is not cached).
 * Every case that asks for thinking names its own model, so the order the
 * cases run in does not matter.
 */

import fs from 'node:fs'
import path from 'node:path'

jest.mock('@anthropic-ai/sdk', () => {
  const Anthropic = jest.fn()
  return { __esModule: true, default: Anthropic, Anthropic }
})

import Anthropic from '@anthropic-ai/sdk'
import type { TextProvider } from '@quilltap/plugin-sdk'
import { AnthropicProvider } from '@/plugins/dist/qtap-plugin-anthropic/provider'
import { REPO_ROOT } from '../../helpers/source-tree'
import {
  ANTHROPIC_STREAM_CASES,
  DEFAULT_ANTHROPIC_MODEL,
  runAnthropicStreamCase,
  type AnthropicAnswer,
  type AnthropicClientLog,
  type RecordedCase,
} from '../../helpers/anthropic-stream-cases'

const FIXTURES = path.join(REPO_ROOT, '__tests__/fixtures/plugins/anthropic-stream')

interface Fixture extends RecordedCase {
  provider: 'anthropic'
  case: string
  model: string
}

function fixture(name: string): Fixture {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf-8')) as Fixture
}

/** Make every client built from now on answer as scripted; returns what they saw. */
function answer(script: AnthropicAnswer): () => AnthropicClientLog {
  const log: AnthropicClientLog = { clients: [], calls: [] }
  ;(Anthropic as unknown as jest.Mock).mockImplementation((clientOptions: Record<string, unknown>) => {
    log.clients.push(clientOptions)
    return {
      messages: {
        create: jest.fn(async (body: Record<string, unknown>) => {
          log.calls.push({ create: JSON.parse(JSON.stringify(body)) })
          return script.create()
        }),
      },
      models: {
        retrieve: jest.fn((model: string) => {
          log.calls.push({ retrieve: model })
          return script.retrieve(model)
        }),
        list: jest.fn(),
      },
    }
  })
  return () => log
}

const CASE_NAMES = Object.keys(ANTHROPIC_STREAM_CASES)

beforeEach(() => {
  jest.clearAllMocks()
})

describe('every case has a recorded fixture', () => {
  it('and no fixture without a case', () => {
    const expected = CASE_NAMES.map((c) => `${c}.json`).sort()
    expect(fs.readdirSync(FIXTURES).sort()).toEqual(expected)
  })
})

describe('anthropic', () => {
  it.each(CASE_NAMES.map((c) => [c]))('streams, answers and asks as recorded: %s', async (name) => {
    const testCase = ANTHROPIC_STREAM_CASES[name]
    const recorded = fixture(name)
    expect(recorded.model).toBe(testCase.model ?? DEFAULT_ANTHROPIC_MODEL)
    const provider = new AnthropicProvider() as unknown as TextProvider
    expect(await runAnthropicStreamCase(provider, testCase, answer)).toEqual({ stream: recorded.stream, send: recorded.send })
  })
})

/**
 * Faults kept in the recording so the move stayed behaviour-neutral, fixed
 * since (and the fixtures re-recorded with them). Each would fail on the
 * recorded behaviour.
 */
describe('anthropic stream fixes since the recording', () => {
  async function streamed(name: string): Promise<Array<Record<string, any>>> {
    const provider = new AnthropicProvider() as unknown as TextProvider
    const result = await runAnthropicStreamCase(provider, ANTHROPIC_STREAM_CASES[name], answer)
    return result.stream.chunks as Array<Record<string, any>>
  }

  it('keeps a streamed redacted_thinking block, with its data, on the final raw response (#548)', async () => {
    const done = (await streamed('streamed-thinking')).find((c) => c.done)
    expect(done?.rawResponse.content).toContainEqual({ type: 'redacted_thinking', data: 'opaque-bytes' })
  })

  it('takes the input and cache counts message_delta carries, not only the output count (#549)', async () => {
    const done = (await streamed('usage-updated-in-delta')).find((c) => c.done)
    expect(done?.usage).toEqual({ promptTokens: 350, completionTokens: 64, totalTokens: 414 })
    expect(done?.cacheUsage).toEqual({ cacheCreationInputTokens: 200, cacheReadInputTokens: 900 })
    expect(done?.rawResponse.usage).toEqual({ input_tokens: 150, output_tokens: 64 })
  })

  it('ends a stream that closes without message_stop with a done chunk from what was collected (#550)', async () => {
    const chunks = await streamed('stream-without-stop')
    const last = chunks[chunks.length - 1]
    expect(last.done).toBe(true)
    expect(last.rawResponse.content).toEqual([{ type: 'text', text: 'Never finished.' }])
    expect(last.rawResponse.stop_reason).toBe('end_turn')
    expect(chunks.filter((c) => c.done)).toHaveLength(1)
  })
})
