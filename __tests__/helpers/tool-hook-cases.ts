/**
 * A fixed set of inputs for a provider's five tool hooks, and the one way to
 * run them, for the tool-hook parity test
 * (refactor-4-17-first-party-plugins.md §7 Phase 8).
 *
 * The outputs of each provider's hand-written hooks on these inputs were
 * recorded into `__tests__/fixtures/plugins/tool-hooks/<plugin>.json` before
 * the hooks were deleted; `provider-tool-hooks-parity.test.ts` holds the hooks
 * `defineProvider` derives to the same outputs. Changing a case here means
 * recording the fixtures again from hooks known to be right.
 */

import type { TextProviderToolHooks } from '@quilltap/plugin-sdk'

const searchTool = {
  type: 'function',
  function: {
    name: 'search_web',
    description: 'Search the web',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What to look for' } },
      required: ['query'],
    },
  },
}

const bareTool = {
  type: 'function',
  function: { name: 'roll_dice' },
}

/** Tools as the host hands them to `formatTools`, universal (OpenAI) shape and otherwise. */
export const FORMAT_TOOLS_CASES: Record<string, unknown[]> = {
  empty: [],
  one: [searchTool],
  'two, one without parameters': [searchTool, bareTool],
  'a tool in another shape is skipped': [{ name: 'not_openai', description: 'flat', parameters: {} }, searchTool],
}

/** Native responses as a provider hands them to `parseToolCalls`. */
export const PARSE_TOOL_CALLS_CASES: Record<string, unknown> = {
  'OpenAI-style message with one call': {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search_web', arguments: '{"query":"lighthouses"}' } }],
        },
      },
    ],
  },
  'two calls, one with empty arguments': {
    choices: [
      {
        message: {
          tool_calls: [
            { id: 'call_a', type: 'function', function: { name: 'search_web', arguments: '{"query":"tides"}' } },
            { id: 'call_b', type: 'function', function: { name: 'roll_dice', arguments: '' } },
          ],
        },
      },
    ],
  },
  'arguments that are not JSON': {
    choices: [{ message: { tool_calls: [{ id: 'call_x', type: 'function', function: { name: 'search_web', arguments: '{not json' } }] } }],
  },
  'top-level tool_calls (Ollama stream)': {
    tool_calls: [{ id: 'call_t', type: 'function', function: { name: 'search_web', arguments: '{"query":"harbours"}' } }],
  },
  'object arguments (Ollama native)': {
    message: { tool_calls: [{ function: { name: 'search_web', arguments: { query: 'gulls' } } }] },
  },
  'no tool calls': { choices: [{ message: { role: 'assistant', content: 'Just prose.' } }] },
  'empty object': {},
  null: null,
  undefined: undefined,
  'a string': 'not a response',
}

/** Model text, for the three text-marker hooks. */
export const TEXT_MARKER_CASES: Record<string, string> = {
  'plain prose': 'The lighthouse keeper looked out over the bay.',
  'function_calls block': [
    'Let me look that up.',
    '<function_calls>',
    '<invoke name="search_web">',
    '<parameter name="query">lighthouses of Maine</parameter>',
    '</invoke>',
    '</function_calls>',
  ].join('\n'),
  'tool_call JSON': 'Checking.\n<tool_call>{"name": "search_web", "arguments": {"query": "tides"}}</tool_call>\nDone.',
  'function_call JSON': '<function_call>{"name": "roll_dice", "arguments": {"sides": 20}}</function_call>',
  'tool_call XML': 'Checking.\n<tool_call><name>search_web</name><arguments><query>tides</query></arguments></tool_call>\nDone.',
  'function_call with params':
    '<function_call name="roll_dice"><param name="sides">20</param><parameter name="count">2</parameter></function_call>',
  'tool_use block': '<tool_use><name>search_web</name><arguments>{"query": "gulls"}</arguments></tool_use>',
  'bare invoke': '<invoke name="roll_dice"><parameter name="sides">6</parameter></invoke>',
  'unclosed marker': 'Hmm <tool_call>{"name": "search_web", "arguments": ',
  'marker inside prose':
    'She said "<function_calls><invoke name="search_web"><parameter name="query">x</parameter></invoke></function_calls>" and laughed.',
  empty: '',
}

/** What one provider's hooks give on every case, in JSON form (undefined keys dropped). */
export interface ToolHookOutputs {
  format: string | null
  formatTools: Record<string, unknown>
  parseToolCalls: Record<string, unknown>
  hasTextToolMarkers: Record<string, unknown>
  parseTextToolCalls: Record<string, unknown>
  stripTextToolMarkers: Record<string, unknown>
}

/** A hook's result, or the error it threw, as plain JSON. */
function outcome(run: () => unknown): unknown {
  try {
    const value = run()
    return value === undefined ? { returned: 'undefined' } : JSON.parse(JSON.stringify({ returned: value })).returned
  } catch (error) {
    return { threw: error instanceof Error ? error.message : String(error) }
  }
}

function each<T>(cases: Record<string, T>, run: (input: T) => unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(cases).map(([name, input]) => [name, outcome(() => run(input))]))
}

/** Run a provider's tool hooks over every case. A missing hook reads as `"missing"`. */
export function runToolHooks(hooks: TextProviderToolHooks | undefined): ToolHookOutputs {
  const h = hooks ?? {}
  const missing = (name: string) => () => {
    throw new Error(`${name} missing`)
  }
  return {
    format: h.format ?? null,
    formatTools: each(FORMAT_TOOLS_CASES, (tools) => (h.formatTools ?? missing('formatTools'))(tools)),
    parseToolCalls: each(PARSE_TOOL_CALLS_CASES, (response) => (h.parseToolCalls ?? missing('parseToolCalls'))(response)),
    hasTextToolMarkers: each(TEXT_MARKER_CASES, (text) => (h.hasTextToolMarkers ?? missing('hasTextToolMarkers'))(text)),
    parseTextToolCalls: each(TEXT_MARKER_CASES, (text) => (h.parseTextToolCalls ?? missing('parseTextToolCalls'))(text)),
    stripTextToolMarkers: each(TEXT_MARKER_CASES, (text) => (h.stripTextToolMarkers ?? missing('stripTextToolMarkers'))(text)),
  }
}
