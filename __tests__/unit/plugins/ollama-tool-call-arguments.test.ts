/**
 * Ollama tool-call arguments on the way out.
 *
 * Quilltap carries an assistant's tool calls in the OpenAI shape, where
 * `function.arguments` is a JSON string. Ollama's `/api/chat` accepts only an
 * object there and answers a string with a 400, so the follow-up request after
 * any tool call failed. The provider sends an object.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals'

import {
  OllamaProvider,
  toOllamaToolArguments,
} from '@/plugins/dist/qtap-plugin-ollama/provider'
import type { LLMParams } from '@quilltap/plugin-sdk'

describe('toOllamaToolArguments', () => {
  it('parses a JSON string into an object', () => {
    expect(toOllamaToolArguments('{"sides":20,"rolls":1}')).toEqual({ sides: 20, rolls: 1 })
  })

  it('passes an object through unchanged', () => {
    const args = { query: 'tea' }
    expect(toOllamaToolArguments(args)).toBe(args)
  })

  it.each([
    ['an empty string', ''],
    ['malformed JSON', '{"sides":'],
    ['a JSON array', '[1,2]'],
    ['a JSON scalar', '42'],
    ['undefined', undefined],
    ['null', null],
  ])('sends {} for %s', (_label, value) => {
    expect(toOllamaToolArguments(value)).toEqual({})
  })
})

describe('OllamaProvider request body with an earlier tool call', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('sends the replayed tool call arguments as an object', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        message: { role: 'assistant', content: 'You rolled a 16.' },
        done: true,
        prompt_eval_count: 1,
        eval_count: 1,
      }),
      text: async () => '',
    })
    global.fetch = fetchMock as unknown as typeof fetch

    const params = {
      model: 'qwen3:8b',
      messages: [
        { role: 'user', content: 'Roll a d20.' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'call_1', type: 'function', function: { name: 'rng', arguments: '{"sides":20}' } },
          ],
        },
        { role: 'tool', toolCallId: 'call_1', content: '16' },
      ],
    } as unknown as LLMParams

    await new OllamaProvider('http://localhost:11434').sendMessage(params, '')

    const body = JSON.parse((fetchMock.mock.calls[0] as any[])[1].body)
    const assistant = body.messages.find((m: any) => m.role === 'assistant')
    expect(assistant.tool_calls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'rng', arguments: { sides: 20 } } },
    ])
  })
})
