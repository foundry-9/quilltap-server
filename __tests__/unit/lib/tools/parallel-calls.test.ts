/**
 * Which tool calls of one response may run together
 * (`lib/tools/parallel-calls.ts`): the allow-list is held to the tools'
 * declared effects, and the steps keep the model's order around every call
 * that changes something.
 */

import {
  PARALLEL_SAFE_BUILT_IN_TOOLS,
  callMayRunAlongside,
  planToolCallSteps,
} from '@/lib/tools/parallel-calls'
import { BUILT_IN_TOOL_EFFECTS, maxEffectOfTool, type ToolEffectSpec } from '@/lib/tools/effects'

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args })

describe('PARALLEL_SAFE_BUILT_IN_TOOLS', () => {
  it('names only built-in tools', () => {
    for (const name of PARALLEL_SAFE_BUILT_IN_TOOLS) {
      expect(Object.prototype.hasOwnProperty.call(BUILT_IN_TOOL_EFFECTS, name)).toBe(true)
    }
  })

  it('names only tools that can never do more than read, whatever their input', () => {
    for (const name of PARALLEL_SAFE_BUILT_IN_TOOLS) {
      expect({ name, max: maxEffectOfTool(name) }).toEqual({ name, max: 'read' })
    }
  })

  // Each of these reads, or declares no effect at all, and still leaves a mark
  // whose order matters. They run alone.
  it.each([
    'whisper',
    'ask_carina',
    'rng',
    'submit_final_response',
    'theme_propose',
    'doc_focus',
    'doc_open_document',
    'help_navigate',
    'read_mail',
    'request_full_context',
  ])('leaves %s to run alone', (name) => {
    expect(PARALLEL_SAFE_BUILT_IN_TOOLS.has(name)).toBe(false)
    expect(callMayRunAlongside(name, {})).toBe(false)
  })

  it('is the list it was when last read against the handlers', () => {
    expect([...PARALLEL_SAFE_BUILT_IN_TOOLS].sort()).toMatchInlineSnapshot(`
[
  "doc_grep",
  "doc_list_blobs",
  "doc_list_files",
  "doc_read_blob",
  "doc_read_file",
  "doc_read_frontmatter",
  "doc_read_heading",
  "find_documents",
  "help_search",
  "help_settings",
  "inventory_list",
  "inventory_read",
  "list_documents",
  "list_images",
  "list_mail",
  "log_grep",
  "log_read",
  "lookup_atlas",
  "lookup_character",
  "lookup_chat_state",
  "lookup_conversations",
  "lookup_group",
  "lookup_memories",
  "lookup_messages",
  "lookup_pictures",
  "lookup_project",
  "lookup_wardrobe",
  "project_info",
  "read_conversation",
  "read_messages",
  "run_sql",
  "search",
  "search_web",
  "self_inventory",
  "terminal_list",
  "theme_check_contrast",
  "theme_lookup_hooks",
  "theme_lookup_tokens",
  "theme_read_draft",
  "wardrobe_history",
  "wardrobe_list",
  "wardrobe_read",
]
`)
  })
})

describe('callMayRunAlongside', () => {
  it('admits a listed built-in read', () => {
    expect(callMayRunAlongside('search_web', { query: 'tides' })).toBe(true)
    expect(callMayRunAlongside('doc_read_file', { path: 'Notes/a.md' })).toBe(true)
  })

  it('refuses every built-in write and delete', () => {
    expect(callMayRunAlongside('doc_write_file', { path: 'a.md', content: 'x' })).toBe(false)
    expect(callMayRunAlongside('doc_delete_file', { path: 'a.md' })).toBe(false)
    expect(callMayRunAlongside('generate_image', { prompt: 'a lamp' })).toBe(false)
    expect(callMayRunAlongside('run_custom', { name: 'anything' })).toBe(false)
  })

  it('refuses a tool nobody declared an effect for (it counts as a write)', () => {
    expect(callMayRunAlongside('some_mcp_tool', {})).toBe(false)
  })

  it('takes a plugin tool at its word when it declares a read or no effect', () => {
    const pluginToolEffects = new Map<string, ToolEffectSpec>([
      ['plugin_lookup', 'read'],
      ['plugin_noop', 'none'],
      ['plugin_writer', 'write'],
    ])
    expect(callMayRunAlongside('plugin_lookup', {}, { pluginToolEffects })).toBe(true)
    expect(callMayRunAlongside('plugin_noop', {}, { pluginToolEffects })).toBe(true)
    expect(callMayRunAlongside('plugin_writer', {}, { pluginToolEffects })).toBe(false)
  })

  it('judges a plugin tool whose effect depends on its input by this call\'s input', () => {
    const fetchOrSend = Object.assign(
      (input: unknown) => ((input as { method?: string }).method === 'GET' ? 'read' as const : 'write' as const),
      { computed: true as const, maxEffect: 'write' as const, usesAllowedUnder: () => null },
    )
    const pluginToolEffects = new Map<string, ToolEffectSpec>([['curl', fetchOrSend]])
    expect(callMayRunAlongside('curl', { method: 'GET' }, { pluginToolEffects })).toBe(true)
    expect(callMayRunAlongside('curl', { method: 'POST' }, { pluginToolEffects })).toBe(false)
  })

  it('never lets a plugin restate a built-in: the built-in name decides', () => {
    const pluginToolEffects = new Map<string, ToolEffectSpec>([['whisper', 'read']])
    expect(callMayRunAlongside('whisper', {}, { pluginToolEffects })).toBe(false)
  })
})

describe('planToolCallSteps', () => {
  it('returns no steps for no calls', () => {
    expect(planToolCallSteps([])).toEqual([])
  })

  it('runs a response of reads as one step', () => {
    expect(planToolCallSteps([call('search_web'), call('doc_read_file'), call('find_documents')])).toEqual([
      { indices: [0, 1, 2], parallel: true },
    ])
  })

  it('makes a lone read a step of one, not a parallel step', () => {
    expect(planToolCallSteps([call('search_web')])).toEqual([{ indices: [0], parallel: false }])
  })

  it('keeps a write between the reads before it and the reads after it', () => {
    const steps = planToolCallSteps([
      call('doc_read_file'),
      call('doc_grep'),
      call('doc_write_file'),
      call('doc_read_file'),
      call('search_web'),
    ])
    expect(steps).toEqual([
      { indices: [0, 1], parallel: true },
      { indices: [2], parallel: false },
      { indices: [3, 4], parallel: true },
    ])
  })

  it('gives each of several writes in a row its own step, in order', () => {
    expect(planToolCallSteps([call('doc_write_file'), call('wardrobe_wear'), call('whisper')])).toEqual([
      { indices: [0], parallel: false },
      { indices: [1], parallel: false },
      { indices: [2], parallel: false },
    ])
  })

  it('covers every call exactly once, in order', () => {
    const calls = [
      call('rng'), call('search'), call('lookup_memories'), call('ask_carina'),
      call('read_conversation'), call('send_mail'), call('list_mail'),
    ]
    const flat = planToolCallSteps(calls).flatMap(step => step.indices)
    expect(flat).toEqual(calls.map((_, i) => i))
  })
})
