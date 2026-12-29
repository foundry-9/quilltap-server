/**
 * A `tool_use` block whose gathered arguments are not a JSON object is marked
 * for the host, which refuses the call. Before, it was handed over with
 * `input: {}`, like a call that takes no arguments, and ran (L327). The mark is
 * the plugin's word to the host and is never sent to Anthropic.
 */

jest.mock('@anthropic-ai/sdk', () => {
  const Anthropic = jest.fn()
  return { __esModule: true, default: Anthropic, Anthropic }
})

import Anthropic from '@anthropic-ai/sdk'
import type { LLMParams } from '@quilltap/plugin-sdk'
import { AnthropicProvider } from '@/plugins/dist/qtap-plugin-anthropic/provider'

const create = jest.fn()

beforeEach(() => {
  create.mockReset()
  ;(Anthropic as unknown as jest.Mock).mockImplementation(() => ({ messages: { create } }))
})

/** A finished message with one tool call per entry, its arguments in the pieces given. */
function streamOf(...calls: string[][]) {
  return (async function* () {
    yield { type: 'message_start', message: { id: 'msg-1', model: 'claude-test', usage: { input_tokens: 5 } } }
    for (const [index, pieces] of calls.entries()) {
      yield { type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu-${index}`, name: 'doc_write_file', input: {} } }
      for (const partial_json of pieces) yield { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } }
      yield { type: 'content_block_stop', index }
    }
    yield { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } }
    yield { type: 'message_stop' }
  })()
}

async function contentOf(...calls: string[][]): Promise<unknown[]> {
  create.mockResolvedValueOnce(streamOf(...calls))
  let content: unknown[] = []
  const params = { model: 'claude-test', messages: [{ role: 'user', content: 'Write it down.' }] } as LLMParams
  for await (const chunk of new AnthropicProvider().streamMessage(params, 'key')) {
    if (chunk.done) content = (chunk.rawResponse as { content: unknown[] }).content
  }
  return content
}

it('marks a call whose arguments are broken JSON, and only that one', async () => {
  expect(await contentOf(['{"path":"a.md",', '"content":"She said "no""}'], ['{"path":"b.md"}'])).toEqual([
    { type: 'tool_use', id: 'toolu-0', name: 'doc_write_file', input: {}, input_unreadable: true },
    { type: 'tool_use', id: 'toolu-1', name: 'doc_write_file', input: { path: 'b.md' } },
  ])
})

it('marks arguments that are JSON but not an object', async () => {
  expect(await contentOf(['"a.md"'], ['[1]'], ['null'])).toEqual(
    [0, 1, 2].map((i) => ({ type: 'tool_use', id: `toolu-${i}`, name: 'doc_write_file', input: {}, input_unreadable: true })),
  )
})

it('takes a call that sent no arguments at all for one that has none', async () => {
  expect(await contentOf([])).toEqual([{ type: 'tool_use', id: 'toolu-0', name: 'doc_write_file', input: {} }])
})

it('sends no mark back when the turn is continued', async () => {
  create.mockResolvedValueOnce(streamOf(['{}']))
  const params = {
    model: 'claude-test',
    messages: [
      { role: 'user', content: 'Write it down.' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'toolu-0', type: 'function', function: { name: 'doc_write_file', arguments: '{}' } }] },
      { role: 'tool', content: 'Rejected', toolCallId: 'toolu-0' },
    ],
  } as LLMParams
  for await (const chunk of new AnthropicProvider().streamMessage(params, 'key')) void chunk
  const sent = JSON.stringify(create.mock.calls[0][0])
  expect(sent).toContain('"tool_use"')
  expect(sent).not.toContain('unreadable')
})
