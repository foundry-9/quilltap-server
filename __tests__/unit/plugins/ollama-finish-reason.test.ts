/**
 * Ollama's `done_reason` on the way in (#949): a reply that reached its output
 * limit reports `length`, streamed or not, so the host does not run a tool
 * call from a reply that was cut off.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals'

import { OllamaProvider } from '@/plugins/dist/qtap-plugin-ollama/provider'
import { extractFinishReason } from '@/lib/llm/extract-finish-reason'

import { parseOpenAIToolCalls } from '@quilltap/plugin-sdk/runtime'
import type { LLMParams } from '@quilltap/plugin-sdk'

const params = { model: 'qwen3:8b', messages: [{ role: 'user', content: 'hi' }] } as unknown as LLMParams
const call = { function: { name: 'roll_dice', arguments: { sides: 20 } } }

const cases: Array<[string, object, object, string]> = [
  ['a cut-off reply', { content: 'Once upon' }, { done_reason: 'length' }, 'length'],
  ['a cut-off reply with a tool call', { content: '', tool_calls: [call] }, { done_reason: 'length' }, 'length'],
  ['a tool call', { content: '', tool_calls: [call] }, { done_reason: 'stop' }, 'tool_calls'],
  ['a finished reply', { content: 'The end.' }, { done_reason: 'stop' }, 'stop'],
  ['an older server that gives no reason', { content: 'The end.' }, {}, 'stop'],
]

describe('Ollama finish reason', () => {
  const originalFetch = global.fetch
  const provider = new OllamaProvider('http://localhost:11434')

  afterEach(() => {
    global.fetch = originalFetch
  })

  it.each(cases)('non-streamed: %s', async (_label, message, end, expected) => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ message, done: true, ...end }),
      text: async () => '',
    } as never) as unknown as typeof fetch

    expect((await provider.sendMessage(params, '')).finishReason).toBe(expected)
  })

  it.each(cases)('streamed: %s', async (_label, message, end, expected) => {
    const lines = [{ message, done: false }, { message: { content: '' }, done: true, ...end }]
    const reads = [new TextEncoder().encode(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')]
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => (reads.length ? { done: false, value: reads.shift() } : { done: true, value: undefined }),
          releaseLock: () => {},
          cancel: async () => {},
        }),
      },
      text: async () => '',
    } as never) as unknown as typeof fetch

    let raw: unknown
    for await (const chunk of provider.streamMessage(params, '')) if (chunk.done) raw = chunk.rawResponse

    expect(extractFinishReason(raw)).toBe(expected)
    // The host's parser still finds the calls beside the new `choices`.
    expect(parseOpenAIToolCalls(raw)).toHaveLength('tool_calls' in message ? 1 : 0)
  })
})
