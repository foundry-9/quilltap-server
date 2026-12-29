/**
 * A Responses-API stream the provider fails (`response.failed`) ends in an
 * error, for OpenAI and Grok alike, and the error is the one the non-streamed
 * path throws for the same response (#542). Before, the stream ignored the
 * event and ended with an empty done chunk, so the Salon saw an empty reply
 * and ran its empty-reply retry instead of showing the provider's reason.
 *
 * The recorded `response-error` fixtures in
 * `__tests__/fixtures/plugins/responses-stream/` hold the same for the case
 * the parity test replays; this file adds a failure after some text, a failed
 * response that carries no error object, and an `error` event.
 */

jest.mock('openai', () => {
  const OpenAI = jest.fn()
  return { __esModule: true, default: OpenAI, OpenAI }
})

import OpenAI from 'openai'
import type { LLMParams, StreamChunk, TextProvider } from '@quilltap/plugin-sdk'
import { OpenAIProvider } from '@/plugins/dist/qtap-plugin-openai/provider'
import { GrokProvider } from '@/plugins/dist/qtap-plugin-grok/provider'

const PROVIDERS: Array<[string, string, () => TextProvider, string]> = [
  ['openai', 'OpenAI', () => new OpenAIProvider() as unknown as TextProvider, 'gpt-4.1'],
  ['grok', 'Grok', () => new GrokProvider() as unknown as TextProvider, 'grok-4'],
]

function failedResponse(error: Record<string, unknown> | null): Record<string, unknown> {
  return {
    id: 'resp_9',
    object: 'response',
    created_at: 1767225600,
    model: 'model-from-server',
    status: 'failed',
    error,
    incomplete_details: null,
    output: [],
  }
}

/** The fake client streams `events` to a stream request and answers `response` otherwise. */
function serve(events: unknown[], response: unknown): void {
  ;(OpenAI as unknown as jest.Mock).mockImplementation(() => ({
    responses: {
      create: jest.fn(async (body: { stream?: boolean }) =>
        body.stream
          ? (async function* () {
              for (const event of events) yield JSON.parse(JSON.stringify(event))
            })()
          : JSON.parse(JSON.stringify(response))
      ),
    },
    models: { list: jest.fn() },
  }))
}

/**
 * The same for a stream request, but through the real SDK's reader: each event
 * is one `data:` line, with no `event:` line to name it.
 */
function serveUnnamedEvents(events: unknown[]): void {
  const { Stream } = jest.requireActual('openai/core/streaming') as typeof import('openai/core/streaming')
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
  ;(OpenAI as unknown as jest.Mock).mockImplementation(() => ({
    responses: { create: jest.fn(async () => Stream.fromSSEResponse(new Response(body), new AbortController())) },
    models: { list: jest.fn() },
  }))
}

async function drain(provider: TextProvider, params: LLMParams): Promise<{ chunks: StreamChunk[]; error?: Error }> {
  const chunks: StreamChunk[] = []
  try {
    for await (const chunk of provider.streamMessage(params, 'sk-test-key')) chunks.push(chunk)
  } catch (error) {
    return { chunks, error: error as Error }
  }
  return { chunks }
}

const messages: LLMParams['messages'] = [{ role: 'user', content: 'Is the reading room open?' }]

beforeEach(() => {
  jest.clearAllMocks()
})

describe.each(PROVIDERS)('%s', (_key, label, make, model) => {
  it('throws the error a response.failed event carries, after the text already streamed, as send does', async () => {
    const failed = failedResponse({ code: 'server_error', message: 'The reading room flooded.' })
    serve(
      [
        { type: 'response.created', sequence_number: 0, response: { ...failedResponse(null), status: 'in_progress' } },
        { type: 'response.output_text.delta', sequence_number: 1, item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'The room is ' },
        { type: 'response.failed', sequence_number: 2, response: failed },
      ],
      failed
    )
    const provider = make()

    const { chunks, error } = await drain(provider, { model, messages })

    expect(chunks).toEqual([{ content: 'The room is ', done: false }])
    expect(chunks.some((c) => c.done)).toBe(false)
    expect(error?.message).toBe(`${label} API error: The reading room flooded.`)

    await expect(provider.sendMessage({ model, messages }, 'sk-test-key')).rejects.toThrow(error!.message)
  })

  it('throws on a response.failed event whose response carries no error object', async () => {
    serve([{ type: 'response.failed', sequence_number: 0, response: failedResponse(null) }], failedResponse(null))

    const { chunks, error } = await drain(make(), { model, messages })

    expect(chunks).toEqual([])
    expect(error?.message).toBe(`${label} API error: the response failed`)
  })
  it.each([
    ['its message', { code: 'server_error', message: 'The lamps went out.' }, 'The lamps went out.'],
    ['a plain sentence when it gives no message', { code: null, message: '' }, 'the response failed'],
  ])('throws on an error event that no SSE event name announces (L335): %s', async (_what, given, words) => {
    serveUnnamedEvents([
      { type: 'response.output_text.delta', sequence_number: 1, item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'The room is ' },
      { type: 'error', ...given, param: null, sequence_number: 2 },
    ])

    const { chunks, error } = await drain(make(), { model, messages })

    expect(chunks).toEqual([{ content: 'The room is ', done: false }])
    expect(error?.message).toBe(`${label} API error: ${words}`)
  })
})
