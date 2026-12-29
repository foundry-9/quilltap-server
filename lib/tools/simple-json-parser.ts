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
 * A body that begins like a call (`{` or `[`, after an optional code fence) and
 * that no tier reads, or that names no tool, is still handed over, marked
 * `argumentsUnreadable`, so that the model is told the call did not run. Any
 * other body returns an empty array: `<tool>` and `<call>` are ordinary words,
 * and what follows them is prose.
 *
 * Only the first block in a response is honoured (one tool call per turn).
 */

import { logger } from '@/lib/logger'
import { parseLLMJsonDetailed, type ParseLLMJsonOptions } from '@/lib/llm/llm-json'
import { llmJsonDebug } from '@/lib/llm/llm-json-log'
import { FORMER_TOOL_NAMES } from './former-names'
import { UNREADABLE_CALL_NAME, type UnreadableCallForm } from './unreadable-call'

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
  /** No tier could read the body, or it names no tool. It must be answered, and never run. */
  argumentsUnreadable?: true
  /** Set with it when the call as a whole could not be read; `toolName` is then for the message only. */
  unreadableForm?: UnreadableCallForm
}

interface ToolCallRequest {
  name: string
  arguments: Record<string, unknown>
  truncated?: true
  argumentsUnreadable?: true
  unreadableForm?: UnreadableCallForm
}

/** How a call's body begins, bare, in a code fence or in an array. */
const BEGINS_LIKE_A_CALL = /^\s*(?:```\w*\s*)?[{[]/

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

/** Keys a model puts its tool's name under by mistake. */
const MISTAKEN_NAME_KEYS = ['tool', 'tool_name', 'toolName', 'function', 'function_name'] as const

/** The tool an object without a usable `name` seems to mean, for the message about it. */
function mistakenlyKeyedName(object: Record<string, unknown>): string | undefined {
  for (const key of MISTAKEN_NAME_KEYS) {
    const value = object[key]
    const name = isPlainObject(value) ? value.name : value
    if (typeof name === 'string' && /^[\w.:-]+$/.test(name.trim())) return name.trim()
  }
  return undefined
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
  const firstObject = tier1Body.indexOf('{')
  const endsInsideObject = (!parsed || parsed.tier === 'repaired') && !closingTag
    && (firstObject === -1 ? !/\]\s*(?:```)?\s*$/.test(tier1Body) : findBalancedBraceEnd(tier1Body, firstObject) === -1)

  const unreadable = (toolName: string | undefined, unreadableForm?: UnreadableCallForm): ParsedSimpleJsonCall => ({
    toolName: toolName ?? UNREADABLE_CALL_NAME,
    arguments: {},
    fullMatch,
    startIndex,
    endIndex,
    parserTier: parsed?.tier ?? 'fail',
    ...(endsInsideObject ? { truncated: true as const } : {}),
    argumentsUnreadable: true,
    ...(unreadableForm ? { unreadableForm } : {}),
  })
  const beginsLikeACall = BEGINS_LIKE_A_CALL.test(tier1Body)

  if (!parsed) {
    const toolName = LEADING_TOOL_NAME.exec(tier1Body)?.[1]
    logger.warn('[SimpleJsonParser] All parser tiers failed; the tool call will not run', {
      tagLength: fullMatch.length,
      toolName,
      beginsLikeACall,
    })
    if (toolName) return [unreadable(toolName)]
    return beginsLikeACall ? [unreadable(undefined, 'simple-json')] : []
  }

  const nameRaw = parsed.object.name
  if (typeof nameRaw !== 'string' || !nameRaw.trim()) {
    logger.warn('[SimpleJsonParser] Parsed object missing string `name`; the tool call will not run', {
      tier: parsed.tier,
      keys: Object.keys(parsed.object),
      beginsLikeACall,
    })
    return beginsLikeACall ? [unreadable(mistakenlyKeyedName(parsed.object), 'simple-json')] : []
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
    ...(parsed.unreadableForm ? { unreadableForm: parsed.unreadableForm } : {}),
  }
}

const ANY_TAG_NAME = OPENING_TAG_ALIASES.join('|')
const ANY_OPENING_TAG = new RegExp(`<(?:${ANY_TAG_NAME})\\s*>`, 'i')

/** What may stand between an opening tag and the first object: a code fence, the start of an array. */
const BEFORE_FIRST_CALL = /\s*(?:```\w*\s*)?(?:\[\s*)?(?=\{)/y
/** What a call's object begins with. An aside such as `{ooc: …}` is not one. */
const CALL_KEYS = ['name', 'arguments', 'parameters', 'id', 'type', ...MISTAKEN_NAME_KEYS].join('|')
/** What may stand between two calls: the comma of a list, a line break, a fence, another opening tag. */
const BETWEEN_CALLS = new RegExp(`(?:[\\s,[\\]]|\`\`\`\\w*|<(?:${ANY_TAG_NAME})\\s*>)*(?=\\{\\s*["'\u201C\u201D]?(?:${CALL_KEYS})["'\u201C\u201D]?\\s*:)`, 'iy')
/** What closes a list or a fence after the last call. */
const AFTER_LAST_CALL = /[\s,]*\]?\s*(?:```)?/y

/** Where a sticky pattern's match at `at` ends, or -1. */
function endOfMatch(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at
  return pattern.test(text) ? pattern.lastIndex : -1
}

/**
 * The end of the calls that follow an opening tag with no closing tag: every
 * object shaped like a call, one after the other or in a list, not only the
 * first, which is the one that runs. The end of the text when one of them never
 * closes, and -1 when no object follows the tag at all.
 */
function endOfUnclosedCalls(text: string, afterTag: number): number {
  let at = endOfMatch(BEFORE_FIRST_CALL, text, afterTag)
  if (at === -1) return -1
  let wrapped = /[`[]/.test(text.slice(afterTag, at))
  for (;;) {
    const end = findBalancedBraceEnd(text, at)
    if (end === -1) return text.length
    const next = endOfMatch(BETWEEN_CALLS, text, end)
    if (next === -1) return wrapped ? endOfMatch(AFTER_LAST_CALL, text, end) : end
    wrapped ||= /[`[]/.test(text.slice(end, next))
    at = next
  }
}

/**
 * Where the first call that opens at or after `from` stands, `[start, end)`
 * with its tags, or null. A tag whose body does not begin like a call is passed
 * over.
 */
export function findSimpleJsonCall(response: string, from: number): [start: number, end: number] | null {
  const opening = new RegExp(`<(${ANY_TAG_NAME})\\s*>`, 'gi')
  opening.lastIndex = from
  let match: RegExpExecArray | null
  while ((match = opening.exec(response)) !== null) {
    const bodyStart = match.index + match[0].length
    if (!BEGINS_LIKE_A_CALL.test(response.slice(bodyStart))) continue
    const closing = new RegExp(`</${match[1]}\\s*>`, 'gi')
    const closed = endOfMatchFrom(closing, response, bodyStart)
    const calls = closed === -1 ? endOfUnclosedCalls(response, bodyStart) : closed
    return [match.index, calls === -1 ? response.length : calls]
  }
  return null
}

/** Where a global pattern's next match after `from` ends, or -1. */
function endOfMatchFrom(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from
  return pattern.test(text) ? pattern.lastIndex : -1
}

/** The text without the blocks that have both their tags. */
function withoutClosedBlocks(text: string): string {
  let stripped = text
  for (const tag of OPENING_TAG_ALIASES) {
    stripped = stripped.replace(new RegExp(`<${tag}\\s*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '')
  }
  return stripped
}

/** Closes the gaps that taking a block out leaves. */
function tidied(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Strip all `<tool_call>` (and alias-tag) blocks from a response for display.
 * Idempotent. Cleans up whitespace artifacts left behind by stripping.
 *
 * After a tag that never closed, every call goes and not only the first one:
 * the second can be a whisper. Prose after the last call is kept, and so is a
 * tag with no object after it.
 */
export function stripSimpleJsonMarkers(response: string): string {
  if (!response) return response

  const text = withoutClosedBlocks(response)
  let stripped = ''
  let kept = 0
  const opening = new RegExp(ANY_OPENING_TAG.source, 'gi')
  let match: RegExpExecArray | null
  while ((match = opening.exec(text)) !== null) {
    const end = endOfUnclosedCalls(text, match.index + match[0].length)
    if (end === -1) continue
    stripped += text.slice(kept, match.index)
    kept = end
    opening.lastIndex = end
  }
  return tidied(stripped + text.slice(kept))
}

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
 * once the blocks with both their tags are out, everything from the first
 * opening tag that is left, also when a whole call follows it. What follows such
 * a tag may be half a call in any shape, so it is not inspected. A tag that is
 * itself cut goes too. Ask only about a reply that was cut off, as for a text
 * block.
 */
export function stripUnfinishedSimpleJson(response: string): string {
  const text = withoutBegunTag(response)
  if (!ANY_OPENING_TAG.test(text)) return text
  const stripped = withoutClosedBlocks(text)
  const open = stripped.search(ANY_OPENING_TAG)
  return tidied(open === -1 ? stripped : stripped.slice(0, open))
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
