import { describe, it, expect } from '@jest/globals'

import { findIncompleteToolCalls } from '@/lib/llm/incomplete-tool-calls'
import { parseOpenAIToolCalls } from '@quilltap/plugin-sdk/runtime'

const whole = { id: 'c1', type: 'function', function: { name: 'roll_dice', arguments: '{"sides":20}' } }
const half = { id: 'c2', type: 'function', function: { name: 'doc_write_file', arguments: '{"path":"a.md","content":"Once' } }

describe('findIncompleteToolCalls', () => {
  it.each([
    ['top-level tool_calls', { tool_calls: [whole, half] }],
    ['top-level toolCalls', { toolCalls: [whole, half] }],
    ['choices[0].message.tool_calls', { choices: [{ message: { tool_calls: [whole, half] } }] }],
    ['choices[0].message.toolCalls', { choices: [{ message: { toolCalls: [whole, half] } }] }],
    ['choices[0].delta.tool_calls', { choices: [{ delta: { tool_calls: [whole, half] } }] }],
    ['choices[0].delta.toolCalls', { choices: [{ delta: { toolCalls: [whole, half] } }] }],
  ])('finds exactly the call the parser skips in %s', (_label, raw) => {
    expect(parseOpenAIToolCalls(raw).map((c) => c.name)).toEqual(['roll_dice'])
    expect(findIncompleteToolCalls(raw)).toEqual([{ name: 'doc_write_file', arguments: {}, callId: 'c2' }])
  })

  it('counts arguments that end in a brace but do not parse', () => {
    const raw = { tool_calls: [{ id: 'c3', type: 'function', function: { name: 'nested', arguments: '{"a":{"b":1}' } }] }
    expect(parseOpenAIToolCalls(raw)).toEqual([])
    expect(findIncompleteToolCalls(raw)).toEqual([{ name: 'nested', arguments: {}, callId: 'c3' }])
  })

  it('leaves alone a call with no arguments, which the parser reads as whole', () => {
    const raw = { tool_calls: [{ id: 'c4', type: 'function', function: { name: 'look', arguments: '' } }] }
    expect(parseOpenAIToolCalls(raw)).toHaveLength(1)
    expect(findIncompleteToolCalls(raw)).toEqual([])
  })

  it('skips a call whose name was never written, and leaves out a blank id', () => {
    const raw = {
      tool_calls: [
        { id: 'c5', type: 'function', function: { name: '', arguments: '{"a' } },
        { id: '', type: 'function', function: { name: 'look', arguments: '{"a' } },
      ],
    }
    expect(findIncompleteToolCalls(raw)).toEqual([{ name: 'look', arguments: {}, callId: undefined }])
  })

  it.each([null, undefined, 'text', {}, { choices: [] }, { choices: [{}] }, { tool_calls: [null, {}] }])(
    'finds nothing in %j',
    (raw) => {
      expect(findIncompleteToolCalls(raw)).toEqual([])
    },
  )
})
