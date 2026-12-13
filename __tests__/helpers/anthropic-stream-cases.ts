/**
 * Scripted Messages API exchanges for the Anthropic provider, and the one way
 * to drive it through them, for the stream-parity test
 * (refactor-4-17-first-party-plugins.md §7 Phase 10: "the Phase 8 and 9
 * parity tests extended to the batch").
 *
 * Each case is a request (`LLMParams`, less the model unless the case names
 * one), the events the server streams back, the message it would answer
 * without streaming, and what the Models API says of the model when the
 * provider asks whether it takes budget thinking. `runAnthropicStreamCase`
 * sends the case through the provider's `streamMessage` and `sendMessage`
 * over a fake Anthropic client and records what the provider asked for (every
 * client it built, every `messages.create` body and `models.retrieve` model,
 * in order) and what it gave the host (every stream chunk, the response).
 *
 * The provider caches a model's thinking capabilities for the life of the
 * process, so every case that asks for thinking names a model of its own: a
 * cached answer must not leak from one case into another.
 *
 * The outputs of the provider as it was before it moved onto the plugin SDK
 * were recorded into `__tests__/fixtures/plugins/anthropic-stream/<case>.json`.
 * Changing a case here means recording the fixtures again from code known to
 * be right.
 */

import type { LLMParams, StreamChunk, TextProvider } from '@quilltap/plugin-sdk'

/** The model asked for, unless a case names its own. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-test-default'

export interface AnthropicStreamCase {
  /** The request, less the model. */
  params: Omit<LLMParams, 'model'>
  /** A model in place of `DEFAULT_ANTHROPIC_MODEL`; unique to the case when it asks for thinking. */
  model?: string
  /** What the server streams; a `{ throws: message }` entry fails the stream there. */
  events: unknown[]
  /** What the server answers without streaming. */
  message: unknown
  /** What `models.retrieve` answers for the model: `{ info }` resolves, `{ rejects }` fails. */
  retrieve?: { info: unknown } | { rejects: string }
}

const weatherTool = {
  name: 'get_weather',
  description: 'The weather in a town',
  input_schema: { type: 'object', properties: { town: { type: 'string' } }, required: ['town'] },
}

const almanacTool = {
  name: 'read_almanac',
  description: 'A page of the almanac',
  input_schema: { type: 'object', properties: { page: { type: 'number' } } },
}

const shortRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'user', content: 'What is the date on the ledger?' },
  ],
}

/** A tool loop in progress: two system blocks, earlier calls and their results. */
const toolLoopRequest: Omit<LLMParams, 'model'> = {
  messages: [
    { role: 'system', content: 'You are a patient archivist.' },
    { role: 'system', content: 'Weather lookups are allowed.' },
    { role: 'user', content: 'What is the weather in Coppergate and Brassford?' },
    {
      role: 'assistant',
      content: 'Asking the service.',
      toolCalls: [
        { id: 'toolu_a1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Coppergate"}' } },
        { id: 'toolu_a2', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Brass' } },
      ],
    },
    { role: 'tool', content: 'Fog, 9 degrees', toolCallId: 'toolu_a1' },
    { role: 'tool', content: 'Rain, 12 degrees', toolCallId: 'toolu_a2' },
    { role: 'tool', content: 'A result with no call to answer' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'toolu_a3', type: 'function', function: { name: 'get_weather', arguments: '' } }] },
    { role: 'tool', content: 'No town given', toolCallId: 'toolu_a3' },
    { role: 'user', content: 'And in Tinmouth?' },
  ],
  maxTokens: 1024,
  tools: [weatherTool],
  toolChoice: 'auto',
}

/**
 * A long conversation (24 messages after the system pair) with a running
 * summary head (flagged for caching unless `summaryFlag` is false), a run of
 * whispers before the newest line, and, when `toolLoop`, a tool round after
 * the newest line.
 */
function longRequest(toolLoop: boolean, summaryFlag = true): LLMParams['messages'] {
  const messages: LLMParams['messages'] = [
    { role: 'system', content: 'You are Odile Pemberton, keeper of the lighthouse at Saltreach.' },
    { role: 'system', content: 'Remember: you speak only as Odile.' },
    { role: 'user', content: 'Summary so far: the lamp failed twice in the autumn gales.', ...(summaryFlag ? { cacheControl: { type: 'ephemeral' as const } } : {}) },
  ]
  for (let i = 1; i <= 10; i++) {
    messages.push({ role: 'assistant', content: `Reply ${i}: the lamp is trimmed and the oil is low.` })
    messages.push({ role: 'user', content: `Line ${i}: how is the lamp tonight?` })
  }
  messages.push({ role: 'assistant', content: 'The previous reply: the tide is turning.' })
  messages.push({ role: 'user', content: '[Whisper] Fennick has gone down to the boathouse.' })
  messages.push({ role: 'user', content: '[Whisper] The barometer is falling.' })
  messages.push({ role: 'user', content: 'Newest line: shall we light the second lamp?' })
  if (toolLoop) {
    messages.push({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'toolu_l1', type: 'function', function: { name: 'read_almanac', arguments: '{"page":12}' } }],
    })
    messages.push({ role: 'tool', content: 'High water at 21:40.', toolCallId: 'toolu_l1' })
  }
  return messages
}

function usage(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { input_tokens: 120, output_tokens: 30, ...extra }
}

function messageStart(u: Record<string, unknown> = usage({ output_tokens: 1 }), model = 'claude-test-served'): Record<string, unknown> {
  return {
    type: 'message_start',
    message: { id: 'msg_s1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: u },
  }
}

function blockStart(index: number, block: Record<string, unknown>): Record<string, unknown> {
  return { type: 'content_block_start', index, content_block: block }
}

function blockDelta(index: number, d: Record<string, unknown>): Record<string, unknown> {
  return { type: 'content_block_delta', index, delta: d }
}

function blockStop(index: number): Record<string, unknown> {
  return { type: 'content_block_stop', index }
}

function messageDelta(stop: string | null, u: Record<string, unknown> = { output_tokens: 30 }): Record<string, unknown> {
  return { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: u }
}

const messageStop = { type: 'message_stop' }

/** A whole streamed text answer. */
function textEvents(text: string[], u?: Record<string, unknown>): unknown[] {
  return [
    messageStart(u),
    blockStart(0, { type: 'text', text: '' }),
    ...text.map((t) => blockDelta(0, { type: 'text_delta', text: t })),
    blockStop(0),
    messageDelta('end_turn'),
    messageStop,
  ]
}

function message(content: unknown[], stop: string | null, u: Record<string, unknown> = usage()): Record<string, unknown> {
  return { id: 'msg_n1', type: 'message', role: 'assistant', model: 'claude-test-served', content, stop_reason: stop, stop_sequence: null, usage: u }
}

const plainMessage = message([{ type: 'text', text: 'The ledger reads the ninth.' }], 'end_turn')

/** A model whose capabilities say it takes budget (`enabled`) thinking, or does not. */
function modelInfo(id: string, enabled: boolean): { info: unknown } {
  return {
    info: {
      id,
      type: 'model',
      display_name: id,
      capabilities: {
        thinking: { supported: true, types: { enabled: { supported: enabled }, adaptive: { supported: true } } },
      },
    },
  }
}

const thinkingMessage = message(
  [
    { type: 'thinking', thinking: 'The ledger is on the desk. ', signature: 'sig-n1' },
    { type: 'thinking', thinking: 'The stamp is clear.', signature: 'sig-n2' },
    { type: 'text', text: 'The ninth' },
    { type: 'text', text: ', by the stamp.' },
  ],
  'end_turn'
)

const cachingParams = (
  profileParameters: Record<string, unknown>,
  toolLoop: boolean,
  tools = true,
  summaryFlag = true
): Omit<LLMParams, 'model'> => ({
  messages: longRequest(toolLoop, summaryFlag),
  maxTokens: 2000,
  ...(tools ? { tools: [weatherTool, almanacTool] } : {}),
  profileParameters: { enableCacheBreakpoints: true, ...profileParameters },
})

const cachedUsage = usage({ cache_creation_input_tokens: 300, cache_read_input_tokens: 4000 })

export const ANTHROPIC_STREAM_CASES: Readonly<Record<string, AnthropicStreamCase>> = {
  'plain-text': {
    params: shortRequest,
    events: textEvents(['The ledger ', 'reads the ninth.']),
    message: plainMessage,
  },

  'thinking-budget': {
    params: { ...shortRequest, maxTokens: 1000, profileParameters: { thinkingBudget: 2048 } },
    model: 'claude-test-thinking-budget',
    retrieve: modelInfo('claude-test-thinking-budget', true),
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'thinking-adaptive': {
    params: { ...shortRequest, maxTokens: 16000, profileParameters: { thinkingBudget: 8000 } },
    model: 'claude-test-thinking-adaptive',
    retrieve: modelInfo('claude-test-thinking-adaptive', false),
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'thinking-no-capabilities': {
    params: { ...shortRequest, profileParameters: { thinkingBudget: 2048 } },
    model: 'claude-test-thinking-bare',
    retrieve: { info: { id: 'claude-test-thinking-bare', type: 'model', display_name: 'Bare' } },
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'thinking-lookup-fails': {
    params: { ...shortRequest, profileParameters: { thinkingBudget: 3000 } },
    model: 'claude-test-thinking-unreadable',
    retrieve: { rejects: 'models endpoint unavailable' },
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'extended-thinking-default-budget': {
    params: { ...shortRequest, profileParameters: { extendedThinking: true } },
    model: 'claude-test-thinking-extended',
    retrieve: modelInfo('claude-test-thinking-extended', true),
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'thinking-budget-too-small': {
    params: { ...shortRequest, profileParameters: { thinkingBudget: 512 } },
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'thinking-budget-too-small-with-flag': {
    params: { ...shortRequest, profileParameters: { thinkingBudget: 512, extendedThinking: true } },
    model: 'claude-test-thinking-flag-fallback',
    retrieve: modelInfo('claude-test-thinking-flag-fallback', true),
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'streamed-thinking': {
    params: { ...shortRequest, profileParameters: { thinkingBudget: 2048 } },
    model: 'claude-test-thinking-streamed',
    retrieve: modelInfo('claude-test-thinking-streamed', true),
    events: [
      messageStart(),
      blockStart(0, { type: 'thinking', thinking: '', signature: '' }),
      blockDelta(0, { type: 'thinking_delta', thinking: 'The ledger ' }),
      blockDelta(0, { type: 'thinking_delta', thinking: 'is on the desk.' }),
      blockDelta(0, { type: 'signature_delta', signature: 'sig-part-1' }),
      blockDelta(0, { type: 'signature_delta', signature: 'sig-part-2' }),
      blockStop(0),
      blockStart(1, { type: 'redacted_thinking', data: 'opaque-bytes' }),
      blockStop(1),
      blockStart(2, { type: 'text', text: '' }),
      blockDelta(2, { type: 'text_delta', text: 'The ninth, ' }),
      blockDelta(2, { type: 'thinking_delta', thinking: ' A stray thought.' }),
      blockDelta(2, { type: 'text_delta', text: '' }),
      blockDelta(2, { type: 'text_delta', text: 'by the stamp.' }),
      blockStop(2),
      messageDelta('end_turn'),
      messageStop,
    ],
    message: thinkingMessage,
  },

  'tool-call': {
    params: toolLoopRequest,
    events: [
      messageStart(),
      blockStart(0, { type: 'text', text: 'Asking ' }),
      blockDelta(0, { type: 'text_delta', text: 'the service.' }),
      blockStop(0),
      blockStart(1, { type: 'tool_use', id: 'toolu_b1', name: 'get_weather', input: {} }),
      blockDelta(1, { type: 'input_json_delta', partial_json: '' }),
      blockDelta(1, { type: 'input_json_delta', partial_json: '{"town":' }),
      blockDelta(1, { type: 'input_json_delta', partial_json: '"Tinmouth"}' }),
      blockStop(1),
      blockStart(2, { type: 'tool_use', id: 'toolu_b2', name: 'get_weather', input: {} }),
      blockStop(2),
      blockStart(3, { type: 'tool_use', id: 'toolu_b3', name: 'get_weather', input: {} }),
      blockDelta(3, { type: 'input_json_delta', partial_json: '{"town":"Brass' }),
      blockStop(3),
      messageDelta('tool_use', { output_tokens: 44 }),
      messageStop,
    ],
    message: message(
      [
        { type: 'text', text: 'Asking the service.' },
        { type: 'tool_use', id: 'toolu_c1', name: 'get_weather', input: { town: 'Tinmouth' } },
      ],
      'tool_use'
    ),
  },

  // #548: the assistant tool-call turn hands back its thinking blocks, signed
  // and redacted, unchanged and in order, ahead of its text and tool_use
  // blocks (caching on: no breakpoint lands on a thinking block). The answer
  // is itself a thinking tool call, whose blocks come back as the response's
  // `thinkingBlocks`.
  'thinking-blocks-replayed': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'user', content: 'What is the weather in Coppergate and Brassford?' },
        {
          role: 'assistant',
          content: 'Asking the service.',
          // What the plugin handed the host for that answer: the blocks, with
          // markers for where its text and its tool call sat.
          thinkingBlocks: [
            { type: 'thinking', thinking: 'Two towns; ask for each.', signature: 'sig-loop-1' },
            { type: 'redacted_thinking', data: 'opaque-loop-bytes' },
            { type: 'text_position' },
            { type: 'tool_use_position', id: 'toolu_r1' },
          ],
          toolCalls: [
            { id: 'toolu_r1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Coppergate"}' } },
          ],
        },
        { role: 'tool', content: 'Fog, 9 degrees', toolCallId: 'toolu_r1' },
      ],
      maxTokens: 1024,
      tools: [weatherTool],
      profileParameters: { thinkingBudget: 2048, enableCacheBreakpoints: true },
    },
    model: 'claude-test-thinking-replayed',
    retrieve: modelInfo('claude-test-thinking-replayed', true),
    events: [
      messageStart(),
      blockStart(0, { type: 'thinking', thinking: '', signature: '' }),
      blockDelta(0, { type: 'thinking_delta', thinking: 'Now Brassford.' }),
      blockDelta(0, { type: 'signature_delta', signature: 'sig-loop-2' }),
      blockStop(0),
      blockStart(1, { type: 'redacted_thinking', data: 'opaque-loop-bytes-2' }),
      blockStop(1),
      blockStart(2, { type: 'tool_use', id: 'toolu_r2', name: 'get_weather', input: {} }),
      blockDelta(2, { type: 'input_json_delta', partial_json: '{"town":"Brassford"}' }),
      blockStop(2),
      messageDelta('tool_use', { output_tokens: 40 }),
      messageStop,
    ],
    message: message(
      [
        { type: 'thinking', thinking: 'Now Brassford.', signature: 'sig-loop-2' },
        { type: 'redacted_thinking', data: 'opaque-loop-bytes-2' },
        { type: 'tool_use', id: 'toolu_r3', name: 'get_weather', input: { town: 'Brassford' } },
      ],
      'tool_use'
    ),
  },

  // #548: thinking blocks are sent back only on a tool-call turn, and only
  // whole: a plain assistant turn's are not sent, nor a list holding anything
  // that is not an Anthropic thinking block (here, a block with no signature).
  'thinking-blocks-not-replayed': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'user', content: 'Is the ledger dated?' },
        {
          role: 'assistant',
          content: 'It is.',
          thinkingBlocks: [{ type: 'thinking', thinking: 'A plain reply.', signature: 'sig-plain' }],
        },
        { role: 'user', content: 'And the weather in Tinmouth?' },
        {
          role: 'assistant',
          content: '',
          thinkingBlocks: [
            { type: 'thinking', thinking: 'Ask the service.', signature: 'sig-ok' },
            { type: 'thinking', thinking: 'No signature here.' },
          ],
          toolCalls: [
            { id: 'toolu_n1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } },
          ],
        },
        { role: 'tool', content: 'Rain, 12 degrees', toolCallId: 'toolu_n1' },
      ],
      maxTokens: 1024,
      tools: [weatherTool],
    },
    events: textEvents(['Rain in Tinmouth.']),
    message: message([{ type: 'text', text: 'Rain in Tinmouth.' }], 'end_turn'),
  },

  // Review of #548: thinking interleaved with tool calls. The blocks come back
  // with markers for the tool calls between them, streamed or not.
  'thinking-interleaved': {
    params: { ...shortRequest, tools: [weatherTool], profileParameters: { thinkingBudget: 2048 } },
    model: 'claude-test-thinking-interleaved',
    retrieve: modelInfo('claude-test-thinking-interleaved', true),
    events: [
      messageStart(),
      blockStart(0, { type: 'thinking', thinking: '', signature: '' }),
      blockDelta(0, { type: 'thinking_delta', thinking: 'Coppergate first.' }),
      blockDelta(0, { type: 'signature_delta', signature: 'sig-i-a' }),
      blockStop(0),
      blockStart(1, { type: 'tool_use', id: 'toolu_i1', name: 'get_weather', input: {} }),
      blockDelta(1, { type: 'input_json_delta', partial_json: '{"town":"Coppergate"}' }),
      blockStop(1),
      blockStart(2, { type: 'thinking', thinking: '', signature: '' }),
      blockDelta(2, { type: 'thinking_delta', thinking: 'Then Brassford.' }),
      blockDelta(2, { type: 'signature_delta', signature: 'sig-i-b' }),
      blockStop(2),
      blockStart(3, { type: 'redacted_thinking', data: 'opaque-i-c' }),
      blockStop(3),
      blockStart(4, { type: 'tool_use', id: 'toolu_i2', name: 'get_weather', input: {} }),
      blockDelta(4, { type: 'input_json_delta', partial_json: '{"town":"Brassford"}' }),
      blockStop(4),
      messageDelta('tool_use', { output_tokens: 60 }),
      messageStop,
    ],
    message: message(
      [
        { type: 'thinking', thinking: 'Coppergate first.', signature: 'sig-i-a' },
        { type: 'tool_use', id: 'toolu_i1', name: 'get_weather', input: { town: 'Coppergate' } },
        { type: 'thinking', thinking: 'Then Brassford.', signature: 'sig-i-b' },
        { type: 'redacted_thinking', data: 'opaque-i-c' },
        { type: 'tool_use', id: 'toolu_i2', name: 'get_weather', input: { town: 'Brassford' } },
      ],
      'tool_use'
    ),
  },

  // Review of #548: text before the thinking. The marker keeps the text first.
  'thinking-after-text': {
    params: { ...shortRequest, tools: [weatherTool], profileParameters: { thinkingBudget: 2048 } },
    model: 'claude-test-thinking-after-text',
    retrieve: modelInfo('claude-test-thinking-after-text', true),
    events: [
      messageStart(),
      blockStart(0, { type: 'text', text: '' }),
      blockDelta(0, { type: 'text_delta', text: 'One moment.' }),
      blockStop(0),
      blockStart(1, { type: 'thinking', thinking: '', signature: '' }),
      blockDelta(1, { type: 'thinking_delta', thinking: 'Ask the service.' }),
      blockDelta(1, { type: 'signature_delta', signature: 'sig-t-a' }),
      blockStop(1),
      blockStart(2, { type: 'tool_use', id: 'toolu_t1', name: 'get_weather', input: {} }),
      blockDelta(2, { type: 'input_json_delta', partial_json: '{"town":"Tinmouth"}' }),
      blockStop(2),
      messageDelta('tool_use', { output_tokens: 30 }),
      messageStop,
    ],
    message: message(
      [
        { type: 'text', text: 'One moment.' },
        { type: 'thinking', thinking: 'Ask the service.', signature: 'sig-t-a' },
        { type: 'tool_use', id: 'toolu_t1', name: 'get_weather', input: { town: 'Tinmouth' } },
      ],
      'tool_use'
    ),
  },

  // Review of #548: the two shapes above, handed back by the host, are sent
  // in the order the model wrote them.
  'thinking-interleaved-replayed': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'user', content: 'What is the weather in Coppergate and Brassford?' },
        {
          role: 'assistant',
          content: '',
          thinkingBlocks: [
            { type: 'thinking', thinking: 'Coppergate first.', signature: 'sig-i-a' },
            { type: 'tool_use_position', id: 'toolu_i1' },
            { type: 'thinking', thinking: 'Then Brassford.', signature: 'sig-i-b' },
            { type: 'redacted_thinking', data: 'opaque-i-c' },
            { type: 'tool_use_position', id: 'toolu_i2' },
          ],
          toolCalls: [
            { id: 'toolu_i1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Coppergate"}' } },
            { id: 'toolu_i2', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Brassford"}' } },
          ],
        },
        { role: 'tool', content: 'Fog, 9 degrees', toolCallId: 'toolu_i1' },
        { role: 'tool', content: 'Rain, 12 degrees', toolCallId: 'toolu_i2' },
        {
          role: 'assistant',
          content: 'One moment.',
          thinkingBlocks: [
            { type: 'text_position' },
            { type: 'thinking', thinking: 'Ask the service.', signature: 'sig-t-a' },
            { type: 'tool_use_position', id: 'toolu_t1' },
          ],
          toolCalls: [
            { id: 'toolu_t1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Tinmouth"}' } },
          ],
        },
        { role: 'tool', content: 'Hail, 2 degrees', toolCallId: 'toolu_t1' },
      ],
      maxTokens: 1024,
      tools: [weatherTool],
    },
    events: textEvents(['Fog, rain and hail.']),
    message: message([{ type: 'text', text: 'Fog, rain and hail.' }], 'end_turn'),
  },

  // Review of #548: blocks whose markers do not name the turn's calls, or that
  // carry no markers, lead the turn (with a warning), as before positions.
  'thinking-positions-unmatched': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'user', content: 'And Saltmere?' },
        {
          role: 'assistant',
          content: 'Asking.',
          thinkingBlocks: [
            { type: 'tool_use_position', id: 'toolu_elsewhere' },
            { type: 'thinking', thinking: 'Saltmere now.', signature: 'sig-u-a' },
          ],
          toolCalls: [
            { id: 'toolu_u1', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Saltmere"}' } },
          ],
        },
        { role: 'tool', content: 'Sun, 14 degrees', toolCallId: 'toolu_u1' },
        {
          role: 'assistant',
          content: 'Again.',
          thinkingBlocks: [{ type: 'redacted_thinking', data: 'opaque-u-b' }],
          toolCalls: [
            { id: 'toolu_u2', type: 'function', function: { name: 'get_weather', arguments: '{"town":"Saltmere"}' } },
          ],
        },
        { role: 'tool', content: 'Still sun', toolCallId: 'toolu_u2' },
      ],
      maxTokens: 1024,
      tools: [weatherTool],
    },
    events: textEvents(['Sun.']),
    message: message([{ type: 'text', text: 'Sun.' }], 'end_turn'),
  },

  // Review of #548: a start event that carries the whole thinking block, with
  // no deltas after it.
  'thinking-whole-in-start': {
    params: { ...shortRequest, tools: [weatherTool], profileParameters: { thinkingBudget: 2048 } },
    model: 'claude-test-thinking-whole-start',
    retrieve: modelInfo('claude-test-thinking-whole-start', true),
    events: [
      messageStart(),
      blockStart(0, { type: 'thinking', thinking: 'All at once.', signature: 'sig-whole' }),
      blockStop(0),
      blockStart(1, { type: 'tool_use', id: 'toolu_w1', name: 'get_weather', input: {} }),
      blockDelta(1, { type: 'input_json_delta', partial_json: '{"town":"Tinmouth"}' }),
      blockStop(1),
      messageDelta('tool_use', { output_tokens: 20 }),
      messageStop,
    ],
    message: message(
      [
        { type: 'thinking', thinking: 'All at once.', signature: 'sig-whole' },
        { type: 'tool_use', id: 'toolu_w1', name: 'get_weather', input: { town: 'Tinmouth' } },
      ],
      'tool_use'
    ),
  },

  // Review of #548: a stream cut before the signature arrived. The block is
  // handed over as it came (no signature); it cannot be sent back.
  'thinking-cut-before-signature': {
    params: { ...shortRequest, tools: [weatherTool], profileParameters: { thinkingBudget: 2048 } },
    model: 'claude-test-thinking-cut',
    retrieve: modelInfo('claude-test-thinking-cut', true),
    events: [
      messageStart(),
      blockStart(0, { type: 'thinking', thinking: '', signature: '' }),
      blockDelta(0, { type: 'thinking_delta', thinking: 'Half a thought' }),
    ],
    message: message([{ type: 'thinking', thinking: 'Half a thought', signature: '' }], null),
  },

  'cache-usage': {
    params: shortRequest,
    events: textEvents(['Cached.'], cachedUsage),
    message: message([{ type: 'text', text: 'Cached.' }], 'end_turn', cachedUsage),
  },

  'cache-read-only-usage': {
    params: shortRequest,
    events: textEvents(['Cached.'], usage({ cache_read_input_tokens: 4000 })),
    message: message([{ type: 'text', text: 'Cached.' }], 'end_turn', usage({ cache_read_input_tokens: 4000 })),
  },

  'no-cache-usage': {
    params: shortRequest,
    events: textEvents(['Uncached.'], { input_tokens: 80, output_tokens: 1 }),
    message: message([{ type: 'text', text: 'Uncached.' }], 'end_turn', { input_tokens: 80, output_tokens: 12 }),
  },

  'usage-updated-in-delta': {
    params: shortRequest,
    events: [
      messageStart(usage({ input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 })),
      blockStart(0, { type: 'text', text: '' }),
      blockDelta(0, { type: 'text_delta', text: 'Counted late.' }),
      blockStop(0),
      messageDelta('max_tokens', { input_tokens: 150, output_tokens: 64, cache_creation_input_tokens: 200, cache_read_input_tokens: 900 }),
      messageStop,
    ],
    message: message([], 'max_tokens', usage({ cache_creation_input_tokens: 0 })),
  },

  'stream-error': {
    params: shortRequest,
    events: [
      messageStart(),
      blockStart(0, { type: 'text', text: '' }),
      blockDelta(0, { type: 'text_delta', text: 'Half an ' }),
      blockDelta(0, { type: 'text_delta', text: 'answer' }),
      { throws: 'upstream connection reset' },
    ],
    message: message([{ type: 'text', text: 'Whole.' }], null),
  },

  'stream-without-blocks': {
    params: shortRequest,
    events: [
      messageStart(),
      blockDelta(0, { type: 'text_delta', text: 'No block was ' }),
      blockDelta(0, { type: 'text_delta', text: 'ever started.' }),
      blockDelta(0, { type: 'input_json_delta', partial_json: '{"a":1}' }),
      messageDelta(null),
      messageStop,
    ],
    message: message([{ type: 'thinking', thinking: 'Only a thought.', signature: 's' }], null),
  },

  'stream-without-stop': {
    params: shortRequest,
    events: [
      messageStart(),
      blockStart(0, { type: 'text', text: '' }),
      blockDelta(0, { type: 'text_delta', text: 'Never finished.' }),
      blockStop(0),
      messageDelta('end_turn'),
    ],
    message: plainMessage,
  },

  'cache-long-context-5m': {
    params: cachingParams({ cacheStrategy: 'system_and_long_context', cacheTTL: '5m' }, false),
    events: textEvents(['Light it.'], cachedUsage),
    message: message([{ type: 'text', text: 'Light it.' }], 'end_turn', cachedUsage),
  },

  'cache-long-context-1h-tool-loop': {
    params: cachingParams({ cacheStrategy: 'system_and_long_context', cacheTTL: '1h' }, true),
    events: textEvents(['High water soon.'], cachedUsage),
    message: message([{ type: 'text', text: 'High water soon.' }], 'end_turn', cachedUsage),
  },

  'cache-default-strategy-no-tools': {
    params: cachingParams({}, false, false),
    events: textEvents(['Light it.'], cachedUsage),
    message: message([{ type: 'text', text: 'Light it.' }], 'end_turn', cachedUsage),
  },

  'cache-long-context-mid-history': {
    params: cachingParams({ cacheStrategy: 'system_and_long_context' }, false, false, false),
    events: textEvents(['Light it.'], cachedUsage),
    message: message([{ type: 'text', text: 'Light it.' }], 'end_turn', cachedUsage),
  },

  'cache-system-only-5m': {
    params: cachingParams({ cacheStrategy: 'system_only', cacheTTL: '5m' }, false),
    events: textEvents(['Light it.'], cachedUsage),
    message: message([{ type: 'text', text: 'Light it.' }], 'end_turn', cachedUsage),
  },

  'cache-system-only-1h': {
    params: cachingParams({ cacheStrategy: 'system_only', cacheTTL: '1h' }, true),
    events: textEvents(['High water soon.'], cachedUsage),
    message: message([{ type: 'text', text: 'High water soon.' }], 'end_turn', cachedUsage),
  },

  'cache-short-conversations': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'assistant', content: 'Good evening.' },
        { role: 'user', content: 'Good evening.' },
        { role: 'user', content: '' },
      ],
      profileParameters: { enableCacheBreakpoints: true, cacheTTL: '1h' },
    },
    events: textEvents(['Evening.']),
    message: message([{ type: 'text', text: 'Evening.' }], 'end_turn'),
  },

  'cache-single-message': {
    params: {
      messages: [{ role: 'user', content: 'Alone.' }],
      profileParameters: { enableCacheBreakpoints: true },
    },
    events: textEvents(['Quite.']),
    message: message([{ type: 'text', text: 'Quite.' }], 'end_turn'),
  },

  'no-cache-one-system': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'system', content: '' },
        { role: 'user', content: 'Summary: the ledger was misfiled.', cacheControl: { type: 'ephemeral' } },
        { role: 'assistant', content: 'Indeed.' },
        { role: 'user', content: 'Where is it now?' },
      ],
      tools: [weatherTool],
      profileParameters: { enableCacheBreakpoints: false, cacheTTL: '1h' },
    },
    events: textEvents(['In the vault.']),
    message: message([{ type: 'text', text: 'In the vault.' }], 'end_turn'),
  },

  'no-cache-several-systems': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        { role: 'user', content: 'Where is the ledger?' },
        { role: 'system', content: 'Speak briefly.' },
      ],
    },
    events: textEvents(['In the vault.']),
    message: message([{ type: 'text', text: 'In the vault.' }], 'end_turn'),
  },

  'no-system': {
    params: { messages: [{ role: 'user', content: 'Where is the ledger?' }], maxTokens: 64 },
    events: textEvents(['In the vault.']),
    message: message([{ type: 'text', text: 'In the vault.' }], 'end_turn'),
  },

  attachments: {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        {
          role: 'user',
          content: 'Read these.',
          attachments: [
            { id: 'att-png', filename: 'a.png', mimeType: 'image/png', size: 4, data: 'iVBORw==' },
            { id: 'att-webp', filename: 'a.webp', mimeType: 'image/webp', size: 4, data: 'UklGRg==' },
            { id: 'att-pdf', filename: 'b.pdf', mimeType: 'application/pdf', size: 4, data: 'JVBERg==' },
            { id: 'att-txt-b64', filename: 'c.txt', mimeType: 'text/plain', size: 23, data: 'VGhlIGxlZGdlciBpcyBpbiB0aGUgdmF1bHQu' },
            { id: 'att-txt-b64-unpadded', filename: 'c2.txt', mimeType: 'text/plain', size: 2, data: 'SGk' },
            { id: 'att-txt-word', filename: 'd.txt', mimeType: 'text/plain', size: 6, data: 'Ledger' },
            { id: 'att-txt-hello', filename: 'd2.txt', mimeType: 'text/plain', size: 5, data: 'hello' },
            { id: 'att-txt-plain', filename: 'e.txt', mimeType: 'text/plain', size: 22, data: 'Plain words, no codes.' },
            { id: 'att-txt-newline', filename: 'f.txt', mimeType: 'text/plain', size: 16, data: 'SGVsbG8=\nd29ybGQ=' },
            { id: 'att-zip', filename: 'g.zip', mimeType: 'application/zip', size: 4, data: 'UEsDBA==' },
            { id: 'att-empty', filename: 'h.jpg', mimeType: 'image/jpeg', size: 0 },
            { id: 'att-url', filename: 'i.jpg', mimeType: 'image/jpeg', size: 4, url: 'https://images.example.test/i.jpg' },
          ],
        },
        {
          role: 'assistant',
          content: 'I attach the inventory.',
          attachments: [
            { id: 'att-asst-pdf', filename: 'inventory.pdf', mimeType: 'application/pdf', size: 4, data: 'JVBERi0=' },
            { id: 'att-asst-png', filename: 'sketch.png', mimeType: 'image/png', size: 4, data: 'iVBORw0=' },
            { id: 'att-asst-txt', filename: 'note.txt', mimeType: 'text/plain', size: 4, data: 'Note' },
          ],
        },
        {
          role: 'assistant',
          content: '',
          attachments: [{ id: 'att-asst-only-doc', filename: 'map.pdf', mimeType: 'application/pdf', size: 4, data: 'JVBERi1=' }],
        },
        {
          role: 'user',
          content: '',
          attachments: [{ id: 'att-bare-png', filename: 'j.png', mimeType: 'image/png', size: 4, data: 'iVBORw1=' }],
        },
        {
          role: 'user',
          content: 'Only unsupported.',
          attachments: [{ id: 'att-docx', filename: 'k.docx', mimeType: 'application/msword', size: 4, data: 'AAAA' }],
        },
      ],
    },
    events: textEvents(['Read.']),
    message: message([{ type: 'text', text: 'Read.' }], 'end_turn'),
  },

  'attachments-cached': {
    params: {
      messages: [
        { role: 'system', content: 'You are a patient archivist.' },
        {
          role: 'user',
          content: 'Summary with a picture.',
          cacheControl: { type: 'ephemeral' },
          attachments: [{ id: 'att-c-png', filename: 'a.png', mimeType: 'image/png', size: 4, data: 'iVBORw==' }],
        },
        {
          role: 'assistant',
          content: '',
          cacheControl: { type: 'ephemeral' },
          attachments: [{ id: 'att-c-pdf', filename: 'b.pdf', mimeType: 'application/pdf', size: 4, data: 'JVBERg==' }],
        },
        { role: 'user', content: 'What do they show?' },
      ],
      profileParameters: { enableCacheBreakpoints: true, cacheTTL: '1h' },
    },
    events: textEvents(['A lighthouse.']),
    message: message([{ type: 'text', text: 'A lighthouse.' }], 'end_turn'),
  },

  'stop-sequences': {
    params: { ...shortRequest, stop: ['###', '', 'END', 'STOP', '---', '%%%'] },
    events: textEvents(['The ninth.']),
    message: message([{ type: 'text', text: 'The ninth.' }], 'stop_sequence'),
  },

  'stop-single': {
    params: { ...shortRequest, stop: '###' },
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'stop-empty': {
    params: { ...shortRequest, stop: [''] },
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },

  'request-timeout': {
    params: {
      ...shortRequest,
      requestTimeoutMs: 45000,
      temperature: 0.4,
      topP: 0.9,
      cacheKey: 'qt-character-0123456789',
      responseFormat: { type: 'json_object' },
      webSearchEnabled: true,
    },
    events: textEvents(['The ninth.']),
    message: plainMessage,
  },
}

/** What the fake Anthropic clients saw for one call of the provider. */
export interface AnthropicClientLog {
  /** The options of every client built, in order. */
  clients: Record<string, unknown>[]
  /** Every call, in order: a `messages.create` body or a `models.retrieve` model. */
  calls: Array<{ create: unknown } | { retrieve: unknown }>
}

/** One side of a recorded exchange; `error` in place of the output when the provider threw. */
export interface RecordedSide {
  clients: Array<{ apiKey: unknown; timeout: unknown; maxRetries: unknown; quilltapUserAgent: boolean }>
  calls: unknown[]
  chunks?: unknown[]
  response?: unknown
  error?: string
}

export interface RecordedCase {
  stream: RecordedSide
  send: RecordedSide
}

/** A JSON round trip: what a reader of the value can tell apart, and nothing else. */
export function plain<T>(value: T): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

/**
 * The fake client's script for one call of the provider: what
 * `messages.create` answers, and what `models.retrieve` answers.
 */
export interface AnthropicAnswer {
  create: () => unknown
  retrieve: (model: string) => Promise<unknown>
}

function recordClients(log: AnthropicClientLog): RecordedSide['clients'] {
  return log.clients.map((options) => {
    const headers = (options.defaultHeaders ?? {}) as Record<string, unknown>
    const ua = headers['User-Agent']
    return {
      apiKey: options.apiKey,
      timeout: options.timeout,
      maxRetries: options.maxRetries,
      quilltapUserAgent: typeof ua === 'string' && ua.startsWith('Quilltap/'),
    }
  })
}

/**
 * Send one case through the provider, streaming and then not, and record both.
 *
 * @param provider The provider under test
 * @param testCase The case
 * @param answer Makes the fake client answer as scripted, and returns what the
 *   clients saw once the call is made
 */
export async function runAnthropicStreamCase(
  provider: TextProvider,
  testCase: AnthropicStreamCase,
  answer: (script: AnthropicAnswer) => () => AnthropicClientLog
): Promise<RecordedCase> {
  const params = { ...testCase.params, model: testCase.model ?? DEFAULT_ANTHROPIC_MODEL } as LLMParams
  const retrieve = async (): Promise<unknown> => {
    const scripted = testCase.retrieve
    if (!scripted) throw new Error('models.retrieve was not scripted for this case')
    if ('rejects' in scripted) throw new Error(scripted.rejects)
    return JSON.parse(JSON.stringify(scripted.info))
  }
  const result: RecordedCase = { stream: { clients: [], calls: [] }, send: { clients: [], calls: [] } }

  const streamLog = answer({
    create: () =>
      (async function* () {
        for (const event of testCase.events) {
          const throws = (event as { throws?: string }).throws
          if (throws !== undefined) throw new Error(throws)
          yield JSON.parse(JSON.stringify(event))
        }
      })(),
    retrieve,
  })
  const chunks: StreamChunk[] = []
  try {
    for await (const chunk of provider.streamMessage(params, 'sk-ant-test')) chunks.push(chunk)
  } catch (error) {
    result.stream.error = error instanceof Error ? error.message : String(error)
  }
  result.stream.chunks = plain(chunks) as unknown[]
  const seenStreaming = streamLog()
  result.stream.clients = recordClients(seenStreaming)
  result.stream.calls = plain(seenStreaming.calls) as unknown[]

  const sendLog = answer({ create: () => JSON.parse(JSON.stringify(testCase.message)), retrieve })
  try {
    result.send.response = plain(await provider.sendMessage(params, 'sk-ant-test'))
  } catch (error) {
    result.send.error = error instanceof Error ? error.message : String(error)
  }
  const seenSending = sendLog()
  result.send.clients = recordClients(seenSending)
  result.send.calls = plain(seenSending.calls) as unknown[]

  return result
}
