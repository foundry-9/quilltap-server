/**
 * Whether a reply's native tool calls may be run: the one reading every tool
 * loop shares. A reply cut off at its output limit runs none; one that ended
 * with no finish reason runs none if a call in it was left unfinished (#1091).
 */

import { cutOffToolResults, readRequestedToolCalls } from '@/lib/services/chat-message/requested-tool-calls'
import { detectToolCallsInResponse } from '@/lib/services/chat-message/tool-execution.service'
import { parseAnthropicToolCalls, parseOpenAIToolCalls } from '@quilltap/plugin-sdk/runtime'

jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({ detectToolCallsInResponse: jest.fn() }))

const call = (id: string, args: string) => ({ id, type: 'function', function: { name: 'roll_dice', arguments: args } })
const reply = (finish_reason: string | null, ...tool_calls: unknown[]) => ({ choices: [{ finish_reason, message: { tool_calls } }] })

const WHOLE = call('c1', '{"sides":20}')
const HALF = call('c2', '{"si')
const BARE = call('c3', '')

beforeEach(() => {
  jest.mocked(detectToolCallsInResponse).mockImplementation((raw) => parseOpenAIToolCalls(raw) as never)
})

const read = (raw: unknown, provider = 'OPENROUTER') => {
  const { toolCalls, cutOff } = readRequestedToolCalls(raw, provider)
  return { ids: toolCalls.map((tc) => tc.callId), cutOff }
}

describe('readRequestedToolCalls', () => {
  it('reads a stated limit as before, half-written call included', () => {
    expect(read(reply('length', WHOLE, HALF))).toEqual({ ids: ['c1', 'c2'], cutOff: 'output-limit' })
  })

  it.each(['OPENROUTER', 'LLAMA_CPP', 'OPENAI_COMPATIBLE'])(
    'finds a half-written call in a %s reply with no finish reason',
    (provider) => {
      expect(read(reply(null, WHOLE, HALF), provider)).toEqual({ ids: ['c1', 'c2'], cutOff: 'no-finish-reason' })
    },
  )

  it('lets whole calls run when no reason was given, since some servers never give one', () => {
    expect(read(reply(null, WHOLE))).toEqual({ ids: ['c1'], cutOff: null })
    expect(read(reply(null, WHOLE), 'OPENAI_COMPATIBLE')).toEqual({ ids: ['c1'], cutOff: null })
  })

  it('takes a call with no argument text for a cut-off one only from a provider that always gives a reason', () => {
    expect(read(reply(null, BARE))).toEqual({ ids: ['c3'], cutOff: 'no-finish-reason' })
    expect(read(reply(null, BARE), 'OPENAI_COMPATIBLE').cutOff).toBeNull()
    expect(read(reply('tool_calls', BARE)).cutOff).toBeNull()
  })

  it('does not call a reply cut off that gave another reason', () => {
    expect(read(reply('tool_calls', WHOLE, HALF))).toEqual({ ids: ['c1'], cutOff: null })
  })
})

// Anthropic's plugin opens a call with `input: {}` and fills it when the block
// closes, so a stream closed partway hands over a call with no arguments (L229).
describe('readRequestedToolCalls, an Anthropic message', () => {
  const HALF_USE = { type: 'tool_use', id: 'toolu-1', name: 'doc_write_file', input: {} }
  const WHOLE_USE = { type: 'tool_use', id: 'toolu-0', name: 'roll_dice', input: { sides: 20 } }
  const message = (stop_reason: string | null, ...content: unknown[]) => ({ type: 'message', role: 'assistant', content, stop_reason })

  beforeEach(() => {
    jest.mocked(detectToolCallsInResponse).mockImplementation((raw) => parseAnthropicToolCalls(raw) as never)
  })

  it('takes a call in a message with no stop reason for a cut-off one, once', () => {
    expect(read(message(null, HALF_USE), 'ANTHROPIC')).toEqual({ ids: ['toolu-1'], cutOff: 'no-finish-reason' })
  })

  it('runs none of its calls, the finished ones included, and keeps their order', () => {
    expect(read(message(null, WHOLE_USE, HALF_USE), 'ANTHROPIC')).toEqual({ ids: ['toolu-0', 'toolu-1'], cutOff: 'no-finish-reason' })
  })

  it('names the context window as a limit', () => {
    expect(read(message('model_context_window_exceeded', HALF_USE), 'ANTHROPIC')).toEqual({ ids: ['toolu-1'], cutOff: 'output-limit' })
  })

  it('runs a call with no arguments from a finished message, and finds nothing in one that asks for no tool', () => {
    expect(read(message('tool_use', HALF_USE), 'ANTHROPIC')).toEqual({ ids: ['toolu-1'], cutOff: null })
    expect(read(message(null, { type: 'text', text: 'Once' }), 'ANTHROPIC')).toEqual({ ids: [], cutOff: null })
  })
})

describe('cutOffToolResults', () => {
  const calls = [{ name: 'roll_dice', arguments: {}, callId: 'c2' }]

  it('blames the output limit only when the provider named it', () => {
    const limit = cutOffToolResults(calls, 'output-limit').toolMessages[0]
    const unstated = cutOffToolResults(calls, 'no-finish-reason').toolMessages[0]
    expect(limit).toMatchObject({ success: false, callId: 'c2', content: expect.stringContaining('output token limit') })
    expect(unstated).toMatchObject({ success: false, callId: 'c2', content: expect.stringContaining('NOT executed') })
    expect(unstated.content).not.toContain('token limit')
  })
})
