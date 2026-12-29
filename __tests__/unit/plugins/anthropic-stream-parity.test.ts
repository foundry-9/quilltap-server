/**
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

  it('marks a tool call whose arguments were broken JSON, which used to look like one with none', async () => {
    const done = (await streamed('tool-call')).find((c) => c.done)
    expect(done?.rawResponse.content.at(-1)).toMatchObject({ id: 'toolu_b3', input: {}, input_unreadable: true })
  })

  it('keeps a streamed redacted_thinking block, with its data, on the final raw response (#548)', async () => {
    const done = (await streamed('streamed-thinking')).find((c) => c.done)
    expect(done?.rawResponse.content).toContainEqual({ type: 'redacted_thinking', data: 'opaque-bytes' })
  })

  it('hands the host every thinking block, signed and redacted, unchanged and in order, streamed or not (#548)', async () => {
    const done = (await streamed('streamed-thinking')).find((c) => c.done)
    expect(done?.thinkingBlocks).toEqual([
      { type: 'thinking', thinking: 'The ledger is on the desk.', signature: 'sig-part-1sig-part-2' },
      { type: 'redacted_thinking', data: 'opaque-bytes' },
      { type: 'text_position' },
    ])
    const provider = new AnthropicProvider() as unknown as TextProvider
    const { send } = await runAnthropicStreamCase(provider, ANTHROPIC_STREAM_CASES['thinking-blocks-replayed'], answer)
    expect((send.response as Record<string, any>).thinkingBlocks).toEqual([
      { type: 'thinking', thinking: 'Now Brassford.', signature: 'sig-loop-2' },
      { type: 'redacted_thinking', data: 'opaque-loop-bytes-2' },
      { type: 'tool_use_position', id: 'toolu_r3' },
    ])
  })

  /** The assistant turns of the first request one side of a case sent. */
  function sentAssistantTurns(side: { calls: unknown[] }): Array<Array<Record<string, any>>> {
    const create = (side.calls as Array<Record<string, any>>).find((c) => c.create)!.create
    return create.messages
      .filter((m: Record<string, any>) => m.role === 'assistant')
      .map((m: Record<string, any>) => m.content)
  }

  /** A follow-up request handing back one answer's thinking blocks with its calls, as the host's door does. */
  function followUp(thinkingBlocks: unknown, content: string, calls: Array<{ id: string; name: string; input: unknown }>) {
    return {
      params: {
        messages: [
          { role: 'system' as const, content: 'You are a patient archivist.' },
          { role: 'user' as const, content: 'Go on.' },
          {
            role: 'assistant' as const,
            content,
            thinkingBlocks: thinkingBlocks as unknown[],
            toolCalls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.input) } })),
          },
          ...calls.map((c) => ({ role: 'tool' as const, content: 'done', toolCallId: c.id })),
        ],
        tools: [],
      },
      events: [],
      message: { id: 'msg_f', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } },
    }
  }

  it.each([['thinking-interleaved'], ['thinking-after-text'], ['thinking-whole-in-start']])(
    'replays an answer\'s blocks in the order the model wrote them, streamed and not: %s',
    async (name) => {
      const provider = new AnthropicProvider() as unknown as TextProvider
      const answered = await runAnthropicStreamCase(provider, ANTHROPIC_STREAM_CASES[name], answer)
      const streamedDone = (answered.stream.chunks as Array<Record<string, any>>).find((c) => c.done)!
      const sent = answered.send.response as Record<string, any>
      for (const [thinkingBlocks, raw] of [
        [streamedDone.thinkingBlocks, streamedDone.rawResponse.content],
        [sent.thinkingBlocks, sent.raw.content],
      ] as Array<[unknown, Array<Record<string, any>>]>) {
        const calls = raw.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input }))
        const text = raw.filter((b) => b.type === 'text').map((b) => b.text).join('')
        const replayed = await runAnthropicStreamCase(provider, followUp(thinkingBlocks, text, calls) as never, answer)
        for (const side of [replayed.stream, replayed.send]) {
          expect(sentAssistantTurns(side)).toEqual([raw])
        }
      }
    }
  )

  it('replays interleaved blocks, and text written before the thinking, in place (#548 review)', async () => {
    const provider = new AnthropicProvider() as unknown as TextProvider
    const result = await runAnthropicStreamCase(provider, ANTHROPIC_STREAM_CASES['thinking-interleaved-replayed'], answer)
    for (const side of [result.stream, result.send]) {
      const [first, second] = sentAssistantTurns(side).map((turn) => turn.map((b) => b.type))
      expect(first).toEqual(['thinking', 'tool_use', 'thinking', 'redacted_thinking', 'tool_use'])
      expect(second).toEqual(['text', 'thinking', 'tool_use'])
    }
  })

  it('leads the turn with the blocks when their positions do not name its calls (#548 review)', async () => {
    const provider = new AnthropicProvider() as unknown as TextProvider
    const result = await runAnthropicStreamCase(provider, ANTHROPIC_STREAM_CASES['thinking-positions-unmatched'], answer)
    for (const side of [result.stream, result.send]) {
      expect(sentAssistantTurns(side).map((turn) => turn.map((b) => b.type))).toEqual([
        ['thinking', 'text', 'tool_use'],
        ['redacted_thinking', 'text', 'tool_use'],
      ])
      expect(JSON.stringify(sentAssistantTurns(side))).not.toContain('_position')
    }
  })

  it('takes a thinking block whole from its start event (#548 review)', async () => {
    const done = (await streamed('thinking-whole-in-start')).find((c) => c.done)
    expect(done?.thinkingBlocks).toEqual([
      { type: 'thinking', thinking: 'All at once.', signature: 'sig-whole' },
      { type: 'tool_use_position', id: 'toolu_w1' },
    ])
  })

  it('never sends back a block with no signature or no payload (#548 review)', async () => {
    const done = (await streamed('thinking-cut-before-signature')).find((c) => c.done)
    expect(done?.thinkingBlocks).toEqual([{ type: 'thinking', thinking: 'Half a thought', signature: '' }])
    const provider = new AnthropicProvider() as unknown as TextProvider
    const call = { id: 'toolu_x1', name: 'get_weather', input: { town: 'Tinmouth' } }
    for (const blocks of [
      // The cut block, with a marker for a call that came after it.
      [...done!.thinkingBlocks, { type: 'tool_use_position', id: 'toolu_x1' }],
      // A good block beside an empty redacted payload: the whole list stays back.
      [
        { type: 'thinking', thinking: 'Fine.', signature: 'sig-ok' },
        { type: 'redacted_thinking', data: '' },
        { type: 'tool_use_position', id: 'toolu_x1' },
      ],
    ]) {
      const replayed = await runAnthropicStreamCase(provider, followUp(blocks, '', [call]) as never, answer)
      for (const side of [replayed.stream, replayed.send]) {
        expect(sentAssistantTurns(side)).toEqual([[{ type: 'tool_use', id: 'toolu_x1', name: 'get_weather', input: { town: 'Tinmouth' } }]])
      }
    }
  })

  it('sends a tool-call turn\'s thinking blocks back, unchanged and in order, ahead of its text and tool_use (#548)', async () => {
    const provider = new AnthropicProvider() as unknown as TextProvider
    const result = await runAnthropicStreamCase(provider, ANTHROPIC_STREAM_CASES['thinking-blocks-replayed'], answer)
    for (const side of [result.stream, result.send]) {
      const create = (side.calls as Array<Record<string, any>>).find((c) => c.create)!.create
      const turn = create.messages.find((m: Record<string, any>) => m.role === 'assistant')
      expect(turn.content).toEqual([
        { type: 'thinking', thinking: 'Two towns; ask for each.', signature: 'sig-loop-1' },
        { type: 'redacted_thinking', data: 'opaque-loop-bytes' },
        { type: 'text', text: 'Asking the service.' },
        { type: 'tool_use', id: 'toolu_r1', name: 'get_weather', input: { town: 'Coppergate' } },
      ])
    }
  })

  it('sends no thinking blocks on a plain turn, nor a list holding anything else (#548)', async () => {
    const provider = new AnthropicProvider() as unknown as TextProvider
    const result = await runAnthropicStreamCase(provider, ANTHROPIC_STREAM_CASES['thinking-blocks-not-replayed'], answer)
    for (const side of [result.stream, result.send]) {
      const create = (side.calls as Array<Record<string, any>>).find((c) => c.create)!.create
      expect(JSON.stringify(create.messages)).not.toContain('thinking')
    }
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
