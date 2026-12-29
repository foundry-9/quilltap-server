/**
 * Unit tests for the shared tool-call threading primitives used by BOTH the
 * Salon's native-tool loop and the Brahma Console orchestrator. These encode
 * the rule whose absence made the console loop: an assistant tool-call turn
 * must carry its `toolCalls`, and each result must be paired back to its call.
 */

import {
  buildAssistantTextMessages,
  buildAssistantToolCallMessages,
  buildToolResultMessages,
} from '@/lib/services/chat-message/tool-call-threading'
import type { ToolMessage } from '@/lib/services/chat-message/types'

describe('buildAssistantToolCallMessages', () => {
  it('attaches the toolCalls array when calls carry provider call IDs', () => {
    const [msg] = buildAssistantToolCallMessages(
      [{ name: 'run_sql', arguments: { sql: 'SELECT 1' }, callId: 'call_1' }],
      '',
    )
    expect(msg.role).toBe('assistant')
    expect(msg.content).toBe('')
    expect(msg.toolCalls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'run_sql', arguments: JSON.stringify({ sql: 'SELECT 1' }) } },
    ])
  })

  it('preserves accompanying prose and forwards reasoning/thoughtSignature', () => {
    const [msg] = buildAssistantToolCallMessages(
      [{ name: 'doc_open_file', arguments: { path: 'a.md' }, callId: 'tc-9' }],
      'Let me open it. ',
      { reasoningContent: 'thinking…', thoughtSignature: 'sig-1' },
    )
    expect(msg.content).toBe('Let me open it. ')
    expect(msg.reasoningContent).toBe('thinking…')
    expect(msg.thoughtSignature).toBe('sig-1')
  })

  it('omits toolCalls entirely when no call has an ID (text-fallback providers)', () => {
    const [msg] = buildAssistantToolCallMessages(
      [{ name: 'image', arguments: { prompt: 'x' } }],
      'Drawing.',
    )
    expect(msg.toolCalls).toBeUndefined()
  })

  it('collapses whitespace-only prose to an empty string', () => {
    const [msg] = buildAssistantToolCallMessages([{ name: 't', arguments: {}, callId: 'c' }], '   \n ')
    expect(msg.content).toBe('')
  })
})

describe('an assistant turn with nothing in it', () => {
  it.each(['', '  \n '])('is no message: %j', (prose) => {
    expect(buildAssistantToolCallMessages([{ name: 'image', arguments: {} }], prose, { thoughtSignature: 'sig-1' })).toEqual([])
    expect(buildAssistantTextMessages(prose, { reasoningContent: 'thinking…' })).toEqual([])
  })

  it('leaves a turn that is text alone as it was written', () => {
    expect(buildAssistantTextMessages(' <tool_call>{}\n', { thoughtSignature: 'sig-1' })).toEqual([
      { role: 'assistant', content: ' <tool_call>{}\n', thoughtSignature: 'sig-1' },
    ])
  })
})

describe('buildAssistantToolCallMessages — thinking blocks (#548)', () => {
  const BLOCKS = [
    { type: 'thinking', thinking: 'Look it up.', signature: 'sig-a' },
    { type: 'redacted_thinking', data: 'opaque-a' },
  ]

  it('puts the response\'s thinking blocks on the tool-call turn, the same list, unchanged and in order', () => {
    const [msg] = buildAssistantToolCallMessages(
      [{ name: 'run_sql', arguments: { sql: 'SELECT 1' }, callId: 'call_1' }],
      '',
      { thinkingBlocks: BLOCKS },
    )
    expect(msg.thinkingBlocks).toBe(BLOCKS)
    expect(msg.thinkingBlocks).toEqual([
      { type: 'thinking', thinking: 'Look it up.', signature: 'sig-a' },
      { type: 'redacted_thinking', data: 'opaque-a' },
    ])
  })

  it('leaves them off a content-only turn (no call ids), which has no tool_use block for them to lead', () => {
    const [msg] = buildAssistantToolCallMessages([{ name: 'image', arguments: {} }], 'Drawing.', { thinkingBlocks: BLOCKS })
    expect(msg).not.toHaveProperty('thinkingBlocks')
  })

  it('has no thinkingBlocks key at all when the response carried none', () => {
    expect(buildAssistantToolCallMessages([{ name: 't', arguments: {}, callId: 'c' }], '')[0]).not.toHaveProperty('thinkingBlocks')
    expect(
      buildAssistantToolCallMessages([{ name: 't', arguments: {}, callId: 'c' }], '', { thinkingBlocks: [] })[0],
    ).not.toHaveProperty('thinkingBlocks')
  })

  it('never puts them on a tool result', () => {
    for (const m of buildToolResultMessages([
      { toolName: 'a', success: true, content: 'ra', callId: 'c1' },
      { toolName: 'b', success: true, content: 'rb' },
    ])) {
      expect(m).not.toHaveProperty('thinkingBlocks')
    }
  })
})

describe('buildToolResultMessages', () => {
  it('emits a native tool-role message paired by toolCallId when a call ID exists', () => {
    const toolMessages: ToolMessage[] = [
      { toolName: 'run_sql', success: true, content: '{"rows":[1]}', callId: 'call_1' },
    ]
    expect(buildToolResultMessages(toolMessages)).toEqual([
      { role: 'tool', content: '{"rows":[1]}', toolCallId: 'call_1', name: 'run_sql', thoughtSignature: undefined, reasoningContent: undefined },
    ])
  })

  it('falls back to a [Tool Result] user message when there is no call ID', () => {
    const toolMessages: ToolMessage[] = [
      { toolName: 'image', success: true, content: 'generated' },
    ]
    expect(buildToolResultMessages(toolMessages)).toEqual([
      { role: 'user', content: '[Tool Result: image]\ngenerated', thoughtSignature: undefined, reasoningContent: undefined, name: undefined },
    ])
  })

  it('preserves order across a mixed batch', () => {
    const toolMessages: ToolMessage[] = [
      { toolName: 'a', success: true, content: 'ra', callId: 'c1' },
      { toolName: 'b', success: true, content: 'rb' },
    ]
    const out = buildToolResultMessages(toolMessages)
    expect(out.map(m => m.role)).toEqual(['tool', 'user'])
    expect(out[0].toolCallId).toBe('c1')
    expect(out[1].content).toBe('[Tool Result: b]\nrb')
  })
})
