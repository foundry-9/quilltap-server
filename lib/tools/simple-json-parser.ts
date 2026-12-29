/**
 * Simple JSON Tool Call Parser
 *
 * Parses `<tool_call>{"name":"...","arguments":{...}}</tool_call>` markers from
 * LLM responses. This is the replacement emission surface for the text-block
 * pseudo-tool format on models without native function calling.
 *
 * The parser is lenient and runs in three tiers, escalating only when an
 * earlier tier fails:
 *
 *   1. Strict   — `JSON.parse` on the substring between the tags.
 *   2. Repaired — same substring, run through `jsonrepair`. Handles trailing
 *                 commas, single quotes, unquoted keys, smart quotes.
 *   3. Brace    — balanced-brace walk starting at the first `{` after the
 *                 opening tag, retry `jsonrepair`. Last resort for emissions
 *                 that drop the closing tag entirely.
 *
 * Tiers 1 and 2 are one call to `parseLLMJsonDetailed` (`lib/llm/llm-json.ts`,
 * the one door for model JSON) in its `toolCallPayload` mode, which reads the
 * body exactly as these tiers always have: `JSON.parse`, then `jsonrepair`
 * with no gate. Stage `strict` is tier `strict`; any other is `repaired`.
 *
 * Opening-tag drift is tolerated: `<tool_call>`, `<toolcall>`, `<tool>`,
 * `<call>`, and `<function_call>` are all accepted aliases. The closing tag
 * must match the opening tag's exact form; a missing closing tag is recoverable
 * via tier 3.
 *
 * If all three tiers fail the parser logs at `warn` with the payload's length.
 * A body that names its tool first, as the format asks, is still handed over,
 * marked `argumentsUnreadable`, so that the model is told the call did not run.
 * Any other returns an empty array: the user sees the assistant's prose, and
 * the tool simply didn't fire.
 *
 * Only the first block in a response is honoured (one tool call per turn).
 */

import { logger } from '@/lib/logger'
import { parseLLMJsonDetailed, type ParseLLMJsonOptions } from '@/lib/llm/llm-json'
import { llmJsonDebug } from '@/lib/llm/llm-json-log'
import { FORMER_TOOL_NAMES } from './former-names'

/** Which tier of the parser produced a result. Surfaced for observability. */
export type SimpleJsonParserTier = 'strict' | 'repaired' | 'brace' | 'fail'

/** A parsed `<tool_call>` block from a response. */
export interface ParsedSimpleJsonCall {
  /** The tool name as written in the JSON `name` field. */
  toolName: string
  /** The JSON `arguments` object. */
  arguments: Record<string, unknown>
  /** Full matched text (for stripping). */
  fullMatch: string
  /** Start index in the original text. */
  startIndex: number
  /** End index in the original text. */
  endIndex: number
  /** Which tier produced the parse. */
  parserTier: SimpleJsonParserTier
  /**
   * The text ends inside the call: its outermost object never closed, and no
   * closing tag followed it. The repair closed it, so its last value may be
   * half of what the model meant. Whether to run it depends on how the reply
   * ended, which only the caller knows (`textToolCallCutOff`).
   */
  truncated?: true
  /** No tier could read the body. It must be answered, and never run. */
  argumentsUnreadable?: true
}

interface ToolCallRequest {
  name: string
  arguments: Record<string, unknown>
  truncated?: true
  argumentsUnreadable?: true
}

/** The tool a body names first, bare, in a code fence or in an array, when the rest of it is not JSON. */
const LEADING_TOOL_NAME =
  /^\s*(?:```\w*\s*)?(?:\[\s*)?\{\s*["'\u201C\u201D]?name["'\u201C\u201D]?\s*:\s*["'\u201C\u201D]([\w.:-]+)["'\u201C\u201D]/

/**
 * Opening-tag aliases accepted by the parser. Order matters only for
 * disambiguation when a response is malformed; otherwise these are equivalent.
 */
const OPENING_TAG_ALIASES = ['tool_call', 'toolcall', 'tool', 'call', 'function_call'] as const

/**
 * Tool-name aliases. Reused from the text-block parser's behaviour so models
 * fluent in one dialect can call the same tool through the other.
 */
const TOOL_NAME_ALIASES: Record<string, string> = {
  // image
  image: 'generate_image',
  create_image: 'generate_image',
  // web search
  web_search: 'search_web',
  // notes
  note: 'create_note',
  // dice
  dice: 'rng',
  roll: 'rng',
  random: 'rng',
  // help
  help: 'help_search',
  search_help: 'help_search',
  settings: 'help_settings',
  navigate: 'help_navigate',
  // projects
  project: 'project_info',
  // wardrobe
  wardrobe: 'wardrobe_list',
  closet: 'wardrobe_list',
  list_wardrobe: 'wardrobe_list',
  read_wardrobe: 'wardrobe_read',
  inspect: 'wardrobe_read',
  set_outfit: 'wardrobe_wear',
  wear_outfit: 'wardrobe_wear',
  outfit: 'wardrobe_wear',
  wear: 'wardrobe_wear',
  change_item: 'wardrobe_wear',
  equip: 'wardrobe_wear',
  layer: 'wardrobe_wear',
  swap: 'wardrobe_wear',
  take_off: 'wardrobe_take_off',
  unequip: 'wardrobe_take_off',
  remove: 'wardrobe_take_off',
  undress: 'wardrobe_take_off',
  rollback_outfit: 'wardrobe_rollback',
  undo_outfit: 'wardrobe_rollback',
  outfit_history: 'wardrobe_history',
  create_wardrobe_item: 'wardrobe_create',
  update_wardrobe_item: 'wardrobe_update',
  edit_wardrobe: 'wardrobe_update',
  archive_wardrobe_item: 'wardrobe_archive',
  discard: 'wardrobe_archive',
  // inventory (objects carried — not clothing)
  list_inventory: 'inventory_list',
  inventory: 'inventory_list',
  read_inventory: 'inventory_read',
  equip_item: 'inventory_equip',
  unequip_item: 'inventory_unequip',
  pick_up: 'inventory_equip',
  inventory_pick_up: 'inventory_equip',
  give_item: 'inventory_give',
  // memory / scriptorium
  scriptorium: 'search',
  memory: 'search',
  memories: 'search',
  search_memory: 'search',
  search_memories: 'search',
  search_scriptorium: 'search',
  // renamed tools, under the names they used to go by
  ...FORMER_TOOL_NAMES,
}

/** Map a tool name as emitted by the LLM to its internal canonical name. */
export function mapSimpleJsonToolName(name: string): string {
  const normalized = name.toLowerCase().trim()
  return TOOL_NAME_ALIASES[normalized] || normalized
}

/**
 * Build the regex that locates a `<tool_call>` (or alias) opening tag,
 * captures everything up to the matching closing tag, and ALSO matches
 * malformed blocks where the closing tag is missing — in which case tier 3
 * picks up the slack.
 */
const TAG_PATTERN = new RegExp(
  `<(${OPENING_TAG_ALIASES.join('|')})\\s*>([\\s\\S]*?)(<\\/\\1\\s*>|$)`,
  'i',
)

/** Quick boolean check — runs before the full parser. */
export function hasSimpleJsonMarkers(response: string): boolean {
  for (const tag of OPENING_TAG_ALIASES) {
    if (response.toLowerCase().includes(`<${tag}>`) || response.toLowerCase().includes(`<${tag} `)) {
      return true
    }
  }
  return false
}

/**
 * Walk `text` starting at `startIdx` (which should point at `{`) and return
 * the index immediately after the matching closing `}`. Respects string
 * literals and `\\` escapes. Returns -1 if no balanced object can be found.
 *
 * Strings are read as loosely as the repair reads them: curly double quotes
 * count, and a `'` opens a string only where a key or a value may begin, so
 * that an apostrophe does not.
 */
function findBalancedBraceEnd(text: string, startIdx: number): number {
  if (text[startIdx] !== '{') return -1

  let depth = 0
  /** The characters that end the string being read, or null outside one. */
  let closers: string | null = null
  /** The last character outside a string that was not a space. */
  let before = ''

  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i]

    if (closers) {
      if (ch === '\\') i++
      else if (closers.includes(ch)) closers = null
      continue
    }

    if (ch === '"' || (ch === "'" && '{[,:'.includes(before))) closers = ch
    else if (ch === '\u201C' || ch === '\u201D') closers = '"\u201C\u201D'
    if (ch.trim()) before = ch
    if (closers) continue

    if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        return i + 1
      }
    }
  }

  return -1
}

/** How a `<tool_call>` body is read: the tool-call mode, with a debug line on a rescue. */
const TOOL_CALL_JSON: ParseLLMJsonOptions = {
  ...llmJsonDebug('simple-json-parser'),
  toolCallPayload: true,
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Try the three tiers, in order. Returns the parsed object plus the tier hit. */
function parseLenient(rawBody: string, fullBlock: string): { object: Record<string, unknown>; tier: SimpleJsonParserTier } | null {
  // Tiers 1 and 2 — strict, then repaired
  const stripped = rawBody.trim()
  if (stripped) {
    try {
      const { value, stage } = parseLLMJsonDetailed<unknown>(stripped, TOOL_CALL_JSON)
      if (isPlainObject(value)) {
        return { object: value, tier: stage === 'strict' ? 'strict' : 'repaired' }
      }
    } catch {
      // fall through to tier 3
    }
  }

  // Tier 3 — balanced brace walk inside the full block (in case the closing
  // tag was dropped entirely and the body bled past it)
  const braceStart = fullBlock.indexOf('{')
  if (braceStart !== -1) {
    const braceEnd = findBalancedBraceEnd(fullBlock, braceStart)
    if (braceEnd !== -1) {
      const candidate = fullBlock.slice(braceStart, braceEnd)
      try {
        const { value } = parseLLMJsonDetailed<unknown>(candidate, TOOL_CALL_JSON)
        if (isPlainObject(value)) {
          return { object: value, tier: 'brace' }
        }
      } catch {
        // give up
      }
    }
  }

  return null
}

/**
 * Parse all `<tool_call>` blocks from a response. Only the FIRST block is
 * actually returned — the spec is "one tool call per turn" and the parser
 * enforces it. Extra blocks are silently dropped.
 */
export function parseSimpleJsonCalls(response: string): ParsedSimpleJsonCall[] {
  if (!response) return []

  const match = response.match(TAG_PATTERN)
  if (!match || match.index === undefined) {
    return []
  }

  const tier1Body = match[2] ?? ''
  const closingTag = match[3]
  const fullMatch = match[0]
  const startIndex = match.index
  const endIndex = startIndex + fullMatch.length

  const parsed = parseLenient(tier1Body, fullMatch)
  const endsInsideObject = (!parsed || parsed.tier === 'repaired') && !closingTag
    && findBalancedBraceEnd(tier1Body, tier1Body.indexOf('{')) === -1

  if (!parsed) {
    const toolName = LEADING_TOOL_NAME.exec(tier1Body)?.[1]
    logger.warn('[SimpleJsonParser] All parser tiers failed; the tool call will not run', {
      tagLength: fullMatch.length,
      toolName,
    })
    if (!toolName) return []
    return [{
      toolName,
      arguments: {},
      fullMatch,
      startIndex,
      endIndex,
      parserTier: 'fail',
      ...(endsInsideObject ? { truncated: true as const } : {}),
      argumentsUnreadable: true,
    }]
  }

  const nameRaw = parsed.object.name
  if (typeof nameRaw !== 'string' || !nameRaw.trim()) {
    logger.warn('[SimpleJsonParser] Parsed object missing string `name`; dropping', {
      tier: parsed.tier,
      keys: Object.keys(parsed.object),
    })
    return []
  }

  const argsRaw = parsed.object.arguments
  const args: Record<string, unknown> =
    argsRaw && typeof argsRaw === 'object' && !Array.isArray(argsRaw)
      ? (argsRaw as Record<string, unknown>)
      : {}

  return [
    {
      toolName: nameRaw.trim(),
      arguments: args,
      fullMatch,
      startIndex,
      endIndex,
      parserTier: parsed.tier,
      ...(endsInsideObject ? { truncated: true as const } : {}),
    },
  ]
}

/** Convert a parsed block to the canonical `{ name, arguments }` request. */
export function convertSimpleJsonToToolCallRequest(parsed: ParsedSimpleJsonCall): ToolCallRequest {
  return {
    name: mapSimpleJsonToolName(parsed.toolName),
    arguments: parsed.arguments,
    ...(parsed.truncated ? { truncated: parsed.truncated } : {}),
    ...(parsed.argumentsUnreadable ? { argumentsUnreadable: parsed.argumentsUnreadable } : {}),
  }
}

/**
 * Strip all `<tool_call>` (and alias-tag) blocks from a response for display.
 * Idempotent. Cleans up whitespace artifacts left behind by stripping.
 */
export function stripSimpleJsonMarkers(response: string): string {
  if (!response) return response

  let stripped = response

  // Remove well-formed open+close blocks for every alias.
  for (const tag of OPENING_TAG_ALIASES) {
    const closed = new RegExp(`<${tag}\\s*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi')
    stripped = stripped.replace(closed, '')
  }

  // Remove dangling opening tags + the JSON object that follows (tier-3-shaped),
  // bare, in a code fence or in an array: the parser runs all three.
  for (const tag of OPENING_TAG_ALIASES) {
    const openOnly = new RegExp(`<${tag}\\s*>\\s*(?:\`\`\`\\w*\\s*)?(?:\\[\\s*)?\\{[\\s\\S]*$`, 'gi')
    stripped = stripped.replace(openOnly, (open) => {
      // Try to truncate at the matching brace if we can; otherwise drop the
      // whole tail.
      const braceStart = open.indexOf('{')
      if (braceStart === -1) return ''
      const braceEnd = findBalancedBraceEnd(open, braceStart)
      if (braceEnd === -1) return ''
      // Keep whatever comes AFTER the balanced object — usually empty under
      // a stop sequence, but if the model snuck content past the brace, we
      // surface it rather than swallow it.
      const after = open.slice(braceEnd)
      const wrapped = /^[^{]*[`[]/.test(open)
      return wrapped ? after.replace(/^\s*\]?\s*(?:```)?/, '') : after
    })
  }

  return stripped.replace(/\n{3,}/g, '\n\n').trim()
}

const ANY_OPENING_TAG = new RegExp(`<(?:${OPENING_TAG_ALIASES.join('|')})\\s*>`, 'i')

/** The fewest letters of a tag's name that count as one begun, so that `<` and `<t` stay prose. */
const MIN_BEGUN_TAG_LETTERS = 2

/** The text without an opening or closing tag that it ends inside of (`<tool_ca`). */
function withoutBegunTag(text: string): string {
  const begun = /<\/?([a-z_]+)(\s*)$/i.exec(text)
  if (!begun || begun[1].length < MIN_BEGUN_TAG_LETTERS) return text
  const name = begun[1].toLowerCase()
  // White space can follow only a whole name.
  const isTag = OPENING_TAG_ALIASES.some((tag) => (begun[2] ? tag === name : tag.startsWith(name)))
  return isTag ? text.slice(0, begun.index).trimEnd() : text
}

/**
 * A cut-off reply without its calls, the one it was still writing included:
 * once the whole calls are out, everything from the first opening tag that is
 * left. What follows such a tag may be half a call in any shape, so it is not
 * inspected. A tag that is itself cut goes too. Ask only about a reply that was
 * cut off, as for a text block.
 */
export function stripUnfinishedSimpleJson(response: string): string {
  const text = withoutBegunTag(response)
  if (!ANY_OPENING_TAG.test(text)) return text
  const stripped = stripSimpleJsonMarkers(text)
  const open = stripped.search(ANY_OPENING_TAG)
  return open === -1 ? stripped : stripped.slice(0, open).trimEnd()
}

/**
 * Escape a string for safe use inside an XML attribute value. Used by the
 * strategy's `formatToolResult` to build `<tool_result name="...">` headers
 * for the continuation slate.
 */
export function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** The canonical stop sequence the strategy passes to providers. */
export const SIMPLE_JSON_STOP_SEQUENCES = ['</tool_call>']
