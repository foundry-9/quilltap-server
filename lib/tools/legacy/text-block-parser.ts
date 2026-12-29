/**
 * Text-Block Tool Call Parser
 *
 * Parses [[TOOL_NAME param="value"]]content[[/TOOL_NAME]] markers from LLM responses
 * and converts them to the standard ToolCallRequest format for execution.
 *
 * This is a richer text-based tool invocation format that supports named parameters,
 * content blocks, and ALL tools — unlike the legacy pseudo-tool format which only
 * supports 3 tools via [TOOL:name]argument[/TOOL].
 *
 * Supports:
 * - Content form: [[TOOL_NAME param="value"]]content here[[/TOOL_NAME]]
 * - Self-closing form: [[TOOL_NAME param="value" /]]
 * - Multiple parameters: [[TOOL_NAME a="1" b="2"]]content[[/TOOL_NAME]]
 * - Case-insensitive tool names
 * - No nested text blocks (non-greedy matching)
 */

import { logger } from '@/lib/logger'
import { FORMER_TOOL_NAMES } from '../former-names'

/**
 * Parsed text-block tool call from text
 */
export interface ParsedTextBlock {
  /** The tool name as written in the marker (before mapping) */
  toolName: string
  /** Named parameters from the opening tag */
  params: Record<string, string>
  /** Content between opening and closing tags (empty string for self-closing) */
  content: string
  /** The full matched text (for replacement/stripping) */
  fullMatch: string
  /** Start index in the original text */
  startIndex: number
  /** End index in the original text */
  endIndex: number
}

/**
 * Standard tool call request format (used locally by convertTextBlockToToolCallRequest)
 */
interface ToolCallRequest {
  name: string
  arguments: Record<string, unknown>
}

/**
 * Map text-block tool names to internal tool names.
 * Case-insensitive — all keys are lowercase.
 */
const TEXT_BLOCK_TOOL_NAME_MAP: Record<string, string> = {
  // Direct mappings
  'whisper': 'whisper',
  'generate_image': 'generate_image',
  'search_web': 'search_web',
  'create_note': 'create_note',
  'rng': 'rng',
  'state': 'state',
  'project_info': 'project_info',
  'help_search': 'help_search',
  'search_help': 'help_search',  // Backward compatibility alias
  'help_settings': 'help_settings',
  'help_navigate': 'help_navigate',
  'navigate': 'help_navigate',  // Common alias

  // Common aliases
  'image': 'generate_image',
  'create_image': 'generate_image',

  'web_search': 'search_web',

  'note': 'create_note',

  'dice': 'rng',
  'roll': 'rng',
  'random': 'rng',

  'help': 'help_search',
  'settings': 'help_settings',

  'project': 'project_info',

  // Wardrobe tools
  'wardrobe_list': 'wardrobe_list',
  'list_wardrobe': 'wardrobe_list',
  'wardrobe': 'wardrobe_list',
  'closet': 'wardrobe_list',

  'wardrobe_read': 'wardrobe_read',
  'read_wardrobe': 'wardrobe_read',
  'inspect': 'wardrobe_read',

  'wardrobe_wear': 'wardrobe_wear',
  'wear': 'wardrobe_wear',
  'equip': 'wardrobe_wear',
  'layer': 'wardrobe_wear',
  'swap': 'wardrobe_wear',
  'set_outfit': 'wardrobe_wear',
  'wear_outfit': 'wardrobe_wear',
  'outfit': 'wardrobe_wear',
  'change_item': 'wardrobe_wear',

  'wardrobe_take_off': 'wardrobe_take_off',
  'take_off': 'wardrobe_take_off',
  'unequip': 'wardrobe_take_off',
  'remove': 'wardrobe_take_off',
  'undress': 'wardrobe_take_off',

  'wardrobe_rollback': 'wardrobe_rollback',
  'rollback_outfit': 'wardrobe_rollback',
  'undo_outfit': 'wardrobe_rollback',

  'wardrobe_history': 'wardrobe_history',
  'outfit_history': 'wardrobe_history',

  'wardrobe_create': 'wardrobe_create',
  'create_wardrobe_item': 'wardrobe_create',

  'wardrobe_update': 'wardrobe_update',
  'update_wardrobe_item': 'wardrobe_update',
  'edit_wardrobe': 'wardrobe_update',

  'wardrobe_archive': 'wardrobe_archive',
  'archive_wardrobe_item': 'wardrobe_archive',
  'discard': 'wardrobe_archive',

  // Inventory tools (objects carried — not clothing)
  'inventory_list': 'inventory_list',
  'list_inventory': 'inventory_list',
  'inventory': 'inventory_list',
  'inventory_read': 'inventory_read',
  'read_inventory': 'inventory_read',
  'inventory_equip': 'inventory_equip',
  'equip_item': 'inventory_equip',
  'inventory_unequip': 'inventory_unequip',
  'unequip_item': 'inventory_unequip',
  'inventory_pick_up': 'inventory_equip',  // folded into equip: an archetype is taken up as an instance
  'pick_up': 'inventory_equip',
  'inventory_create': 'inventory_create',
  'create_inventory_item': 'inventory_create',
  'inventory_update': 'inventory_update',
  'update_inventory_item': 'inventory_update',
  'inventory_archive': 'inventory_archive',
  'archive_inventory_item': 'inventory_archive',
  'inventory_give': 'inventory_give',
  'give_item': 'inventory_give',

  // Scriptorium search
  'search': 'search',
  'scriptorium': 'search',
  'memory': 'search',
  'memories': 'search',
  'search_memory': 'search',
  'search_memories': 'search',
  'search_scriptorium': 'search',

  // Renamed tools, under the names they used to go by
  ...FORMER_TOOL_NAMES,
}

/**
 * Map parameter aliases to canonical parameter names per tool.
 * Format: { toolName: { alias: canonicalName } }
 */
const PARAM_ALIAS_MAP: Record<string, Record<string, string>> = {
  whisper: {
    'to': 'target',
    'recipient': 'target',
    'character': 'target',
    'msg': 'message',
    'text': 'message',
  },
  generate_image: {
    'description': 'prompt',
    'desc': 'prompt',
  },
  search_web: {
    'search': 'query',
    'q': 'query',
  },
  rng: {
    'dice': 'type',
    'roll': 'type',
  },
  help_search: {
    'search': 'query',
    'q': 'query',
  },
  help_settings: {
    'section': 'category',
    'type': 'category',
  },
  wardrobe_wear: {
    'id': 'item_id',
    'title': 'item_title',
    'name': 'item_title',
  },
  wardrobe_take_off: {
    'id': 'item_id',
    'title': 'item_title',
    'name': 'item_title',
  },
  wardrobe_read: {
    'id': 'item_id',
    'title': 'item_title',
    'name': 'item_title',
  },
  wardrobe_archive: {
    'id': 'item_id',
    'title': 'item_title',
    'name': 'item_title',
  },
  wardrobe_update: {
    // `id`/`name` locate the item; `title` is the NEW name, so it is NOT aliased.
    'id': 'item_id',
    'name': 'item_title',
    'cue': 'image_prompt',
    'context': 'appropriateness',
  },
  wardrobe_create: {
    'name': 'title',
    'type': 'types',
    'context': 'appropriateness',
    'cue': 'image_prompt',
    'to': 'recipient',
    'for': 'recipient',
    'give_to': 'recipient',
    'gift_to': 'recipient',
    'components': 'component_item_ids',
    'component_ids': 'component_item_ids',
    'component_names': 'component_titles',
  },
  inventory_read: { 'id': 'ref', 'title': 'ref', 'name': 'ref', 'item': 'ref' },
  inventory_equip: { 'id': 'ref', 'title': 'ref', 'name': 'ref', 'item': 'ref', 'archetype': 'ref', 'items': 'refs' },
  inventory_unequip: { 'id': 'ref', 'title': 'ref', 'name': 'ref', 'item': 'ref', 'items': 'refs' },
  inventory_update: { 'id': 'ref', 'item': 'ref', 'image': 'image_description', 'looks': 'image_description', 'max': 'max_equipped' },
  inventory_archive: { 'id': 'ref', 'title': 'ref', 'name': 'ref', 'item': 'ref' },
  inventory_give: { 'id': 'ref', 'title': 'ref', 'name': 'ref', 'item': 'ref', 'recipient': 'to', 'target': 'to' },
  inventory_create: { 'image': 'image_description', 'looks': 'image_description', 'max': 'max_equipped' },
  search: {
    'search': 'query',
    'q': 'query',
    'count': 'limit',
    'max': 'limit',
  },
}

/**
 * Map of which parameter receives the content block for each tool.
 * If a tool isn't listed here, content maps to 'content' by default.
 */
const CONTENT_PARAM_MAP: Record<string, string> = {
  inventory_create: 'description',
  wardrobe_create: 'description',
  whisper: 'message',
  generate_image: 'prompt',
  search_web: 'query',
  create_note: 'content',
  help_search: 'query',
  search: 'query',
}

/**
 * Map a text-block tool name to the internal tool name
 */
export function mapTextBlockToolName(name: string): string {
  const normalized = name.toLowerCase().trim()
  return TEXT_BLOCK_TOOL_NAME_MAP[normalized] || normalized
}

/** What follows a value that is the tag's last, and one that may not be. */
const TAG_ENDS = String.raw`\s*(?:\/?\]\]|$)`
const VALUE_ENDS = String.raw`(?:\s+\w+\s*=|${TAG_ENDS})`
/** The same after a value that a plain `"` opened: a parameter there has plain quotes too, or it is inside the value. */
const PLAIN_VALUE_ENDS = String.raw`(?:\s+\w+\s*=\s*(?:"(?!${TAG_ENDS})|'[^']*'${VALUE_ENDS})|${TAG_ENDS})`

/**
 * A parameter's value, in each way it can be quoted: `\"value\"` (a common LLM
 * artifact), `"value"` and `'value'`. `group` opens the group around the text
 * between the quotes.
 *
 * No text can be read in two ways, here or in {@link PARAMS}. Were a `\"` both
 * a closing quote and an escaped one, an unclosed tag would be tried in twice
 * as many ways for every parameter in it. So what follows a `\"` decides: it
 * closes a value that a `\"` opened where another parameter or the tag's end
 * comes next, and one that a plain `"` opened where a plainly quoted parameter
 * or the tag's end does.
 */
const paramValue = (group: '(' | '(?:'): string => [
  String.raw`\\"${group}(?:[^"\\]|\\(?!"${VALUE_ENDS}).)*)(?:"|\\"(?=${VALUE_ENDS}))`,
  String.raw`"${group}(?:[^"\\]|\\(?!"${PLAIN_VALUE_ENDS}).)*)(?:"|\\"(?=${PLAIN_VALUE_ENDS}))`,
  String.raw`'${group}[^']*)'`,
].join('|')

/** The parameters of an opening tag: the one pattern every reader here is built from. */
const PARAMS = String.raw`(?:\s+\w+\s*=\s*(?:${paramValue('(?:')}))*`

/** The closing tag of a content block. */
const CLOSING_TAG = /\[\[\/(\w+)\]\]/g

/** A quoted value as the model meant it, without the backslashes. One at the very end is half of an escape that was cut. */
const unescapeValue = (value: string): string => value.replace(/\\(.|$)/g, '$1')

/** Parse named parameters from a tag's attribute string. */
function parseTagParams(attrString: string): Record<string, string> {
  const params: Record<string, string> = {}
  const paramPattern = new RegExp(String.raw`(\w+)\s*=\s*(?:${paramValue('(')})`, 'g')
  let match
  while ((match = paramPattern.exec(attrString)) !== null) {
    const value = match[2] ?? match[3] ?? match[4]
    params[match[1]] = value ? unescapeValue(value) : value
  }
  return params
}

/**
 * Parse all text-block tool calls from response text.
 *
 * Supports two forms:
 * 1. Content form: [[TOOL_NAME param="value"]]content[[/TOOL_NAME]]
 * 2. Self-closing form: [[TOOL_NAME param="value" /]]
 *
 * @param response - The LLM's text response
 * @returns Array of parsed text-block tool calls
 */
export function parseTextBlockCalls(response: string): ParsedTextBlock[] {
  const results: ParsedTextBlock[] = []

  // Content form: [[TOOL_NAME params]]content[[/TOOL_NAME]]
  // Tool name: word characters (letters, digits, underscore)
  // Non-greedy content match to prevent spanning across blocks
  const contentPattern = new RegExp(String.raw`\[\[(\w+)(${PARAMS})\s*\]\]([\s\S]*?)\[\[\/\1\]\]`, 'iy')
  // Tried only at an opening whose closing tag comes later. Without one the
  // content is read to the end of the text for every opening, which in a long
  // reply full of `[[wiki links]]` grows with the square of its length.
  const lastClosing = new Map<string, number>()
  for (const closing of response.matchAll(CLOSING_TAG)) lastClosing.set(closing[1].toLowerCase(), closing.index)
  let match
  let from = 0
  for (const opening of response.matchAll(/\[\[(\w+)/g)) {
    if (opening.index < from || (lastClosing.get(opening[1].toLowerCase()) ?? -1) < opening.index) continue
    contentPattern.lastIndex = opening.index
    match = contentPattern.exec(response)
    if (match === null) continue
    from = match.index + match[0].length
    const toolName = match[1]
    const attrString = match[2]
    const content = match[3].trim()

    results.push({
      toolName,
      params: parseTagParams(attrString),
      content,
      fullMatch: match[0],
      startIndex: match.index,
      endIndex: match.index + match[0].length,
    })
  }

  // Self-closing form: [[TOOL_NAME params /]]
  const selfClosingPattern = new RegExp(String.raw`\[\[(\w+)(${PARAMS})\s*\/\]\]`, 'gi')
  while ((match = selfClosingPattern.exec(response)) !== null) {
    // Skip if this overlaps with a content-form match
    const startIdx = match.index
    const endIdx = match.index + match[0].length
    const overlaps = results.some(r =>
      (startIdx >= r.startIndex && startIdx < r.endIndex) ||
      (endIdx > r.startIndex && endIdx <= r.endIndex)
    )
    if (overlaps) continue

    results.push({
      toolName: match[1],
      params: parseTagParams(match[2]),
      content: '',
      fullMatch: match[0],
      startIndex: startIdx,
      endIndex: endIdx,
    })
  }

  // Sort by position
  results.sort((a, b) => a.startIndex - b.startIndex)

  return results
}

/**
 * Resolve parameter aliases for a given tool.
 * Returns a new params object with canonical parameter names.
 */
function resolveParamAliases(toolName: string, params: Record<string, string>): Record<string, string> {
  const aliases = PARAM_ALIAS_MAP[toolName]
  if (!aliases) return { ...params }

  const resolved: Record<string, string> = {}
  for (const [key, value] of Object.entries(params)) {
    const canonical = aliases[key.toLowerCase()] || key
    resolved[canonical] = value
  }
  return resolved
}

/**
 * Convert a parsed text-block to the standard ToolCallRequest format.
 *
 * Maps tool name aliases, parameter aliases, and content to the appropriate
 * tool argument using per-tool mappings.
 */
/**
 * Parameters that stay text even when they look like a number or a boolean:
 * search words, names and dates ("1968", "2026-11-18") are not numbers.
 */
const TEXT_ONLY_PARAMS = new Set([
  'query', 'message', 'prompt', 'content', 'target',
  // The research kit's lookups (lib/research/).
  'text', 'name', 'store', 'folder', 'character', 'owner', 'conversation',
  'group', 'project', 'since', 'until', 'modified_since', 'fields',
])

/** The only non-text parameters the `inventory_*` tools take. */
const INVENTORY_BOOLEAN_PARAMS = new Set(['archived', 'equip'])
const INVENTORY_NUMBER_PARAMS = new Set(['max_equipped'])

export function convertTextBlockToToolCallRequest(parsed: ParsedTextBlock): ToolCallRequest {
  const internalName = mapTextBlockToolName(parsed.toolName)
  const resolvedParams = resolveParamAliases(internalName, parsed.params)

  // Build arguments from resolved params
  const args: Record<string, unknown> = { ...resolvedParams }

  // Map content to the tool-specific content parameter
  if (parsed.content) {
    const contentParam = CONTENT_PARAM_MAP[internalName] || 'content'
    // Only set if not already provided as a named param
    if (!args[contentParam]) {
      args[contentParam] = parsed.content
    }
  }

  // Convert numeric-looking values. The inventory tools name their few
  // non-text parameters, so their names, titles and descriptions stay text
  // even when they look like "42" or "true".
  const inventoryTool = internalName.startsWith('inventory_')
  for (const [key, value] of Object.entries(args)) {
    if (inventoryTool) {
      if (typeof value !== 'string') continue
      if (INVENTORY_BOOLEAN_PARAMS.has(key) && (value === 'true' || value === 'false')) {
        args[key] = value === 'true'
      } else if (INVENTORY_NUMBER_PARAMS.has(key) && value.trim() !== '' && !isNaN(Number(value))) {
        args[key] = Number(value)
      }
      continue
    }
    if (typeof value === 'string') {
      if (value === 'true') {
        args[key] = true
      } else if (value === 'false') {
        args[key] = false
      } else {
        const num = Number(value)
        if (!isNaN(num) && value.trim() !== '' && !TEXT_ONLY_PARAMS.has(key)) {
          args[key] = num
        }
      }
    }
  }

  // wardrobe_wear / wardrobe_take_off take an `operations` array; the flat
  // text-block syntax expresses a single operation, so wrap the resolved
  // mode/item/slot into a one-element array. (The legacy surface is single-op.)
  if (internalName === 'wardrobe_wear' || internalName === 'wardrobe_take_off') {
    const { mode, item_id, item_title, slot, ...rest } = args
    const op: Record<string, unknown> = {}
    if (mode !== undefined) op.mode = mode
    if (item_id !== undefined) op.item_id = item_id
    if (item_title !== undefined) op.item_title = item_title
    if (slot !== undefined) op.slot = slot
    return {
      name: internalName,
      arguments: { ...rest, operations: [op] },
    }
  }

  // inventory_equip / inventory_unequip take a `refs` array; the flat syntax
  // names one `ref`, or several comma-separated in `refs`.
  if (internalName === 'inventory_equip' || internalName === 'inventory_unequip') {
    const { ref, refs, ...rest } = args
    const list = [
      ...(ref !== undefined ? [String(ref)] : []),
      ...(typeof refs === 'string' ? refs.split(',') : Array.isArray(refs) ? refs.map(String) : []),
    ].map((value) => value.trim()).filter(Boolean)
    return { name: internalName, arguments: { ...rest, refs: list } }
  }

  return {
    name: internalName,
    arguments: args,
  }
}

const CONTENT_BLOCK = new RegExp(String.raw`\[\[\w+${PARAMS}\s*\]\][\s\S]*?\[\[\/\w+\]\]`, 'gi')
const SELF_CLOSING_BLOCK = new RegExp(String.raw`\[\[\w+${PARAMS}\s*\/\]\]`, 'gi')

/** A whole opening tag, of either form: exactly those `parseTextBlockCalls` reads. */
const ANY_OPENING_TAG = new RegExp(String.raw`\[\[\w+${PARAMS}\s*\/?\]\]`)

/**
 * Strip all text-block markers from response text for display.
 *
 * Removes both content-form and self-closing text blocks so the displayed
 * response is clean. Tool execution status is shown separately in the UI.
 */
export function stripTextBlockMarkers(response: string): string {
  // Remove content-form blocks: [[TOOL]]content[[/TOOL]]. No block ends after the
  // last closing tag, and past it every opening would be read to the end of the text.
  let closedEnd = 0
  for (const closing of response.matchAll(CLOSING_TAG)) closedEnd = closing.index + closing[0].length
  let stripped = response.slice(0, closedEnd).replace(CONTENT_BLOCK, '') + response.slice(closedEnd)

  // Remove self-closing blocks: [[TOOL params /]]
  stripped = stripped.replace(SELF_CLOSING_BLOCK, '')

  // Clean up whitespace artifacts
  stripped = stripped
    .replace(/\n{3,}/g, '\n\n')
    .replace(/  +/g, ' ')
    .trim()

  return stripped
}

/**
 * Whether a response holds an opening tag that {@link parseTextBlockCalls}
 * would read. The Salon asks this before it parses: a tag missed here is a call
 * that never runs and stays in the reply.
 */
export function hasTextBlockMarkers(response: string): boolean {
  return ANY_OPENING_TAG.test(response)
}

/** Every tool name the markers map to. */
const TEXT_BLOCK_TOOL_NAMES: ReadonlySet<string> = new Set(Object.values(TEXT_BLOCK_TOOL_NAME_MAP))

/** A whole opening tag at the start of the text. */
const OPENING_TAG = new RegExp(String.raw`^\[\[\w+(${PARAMS})\s*\]\]`)

/** An opening tag the text ends inside of: in its parameters, or before any. */
const OPENING_TAG_IN_PARAMS = /^\[\[\w+\s+\w+\s*=/
const OPENING_TAG_WITHOUT_PARAMS = /^\[\[\w+\s*(?:\w*|\/?\]?)$/

/** The tool whose `response` is the answer itself, and not something to act on. */
const FINAL_ANSWER_TOOL = 'submit_final_response'

/** A tag's name and its parameters up to one that is not whole. */
const TAG_START = new RegExp(String.raw`^\[\[\w+(${PARAMS})`)
/** What may stand after a closed value in a tag that was cut off. Anything else, and its quote was one inside the value. */
const AFTER_CLOSED_VALUE = /^(?:\s*(?:\/?\]?$|\/?\]\])|\s+\w*(?:$|\s*=))/
/** The opening of the answer's value; what follows is the answer. */
const FINAL_ANSWER_OPENING = /^\[\[\w+\s(?:[\s\S]*?\s)??response\s*=\s*(?:\\"|["'])/

/**
 * The text so far of the final answer that `tag`, the rest of a cut-off reply,
 * was submitting; undefined when none of it came.
 */
function unfinishedFinalAnswer(tag: string): string | undefined {
  const start = TAG_START.exec(tag)
  const closed = start && AFTER_CLOSED_VALUE.test(tag.slice(start[0].length)) ? parseTagParams(start[1]).response : undefined
  if (closed !== undefined) return closed || undefined
  const opening = FINAL_ANSWER_OPENING.exec(tag)
  if (!opening) return undefined
  return unescapeValue(tag.slice(opening[0].length)) || undefined
}

/**
 * The call a reply was still writing when it ended: a marker opened after the
 * last closed block and never closed, or cut off inside its opening tag. Null
 * when there is none.
 *
 * Ask only about a reply that was cut off. In a finished one an unclosed marker
 * is something the model wrote, and everything after it is prose. A marker with
 * no parameters counts only under a tool's own name, so that a `[[wiki link]]`
 * or a loose alias such as `[[note]]` is not taken for a call.
 *
 * `finalAnswer` is what had arrived of the answer in a `submit_final_response`,
 * for a caller that will not ask again. No other tool's half-written arguments
 * are handed over: half an answer can be read, and half a call must not run.
 */
export function findUnfinishedTextBlock(
  response: string,
): { name: string; startIndex: number; finalAnswer?: string } | null {
  const closed = parseTextBlockCalls(response)
  const from = closed.reduce((end, block) => Math.max(end, block.endIndex), 0)
  const tail = response.slice(from)
  const lastTagEnd = tail.lastIndexOf(']]')

  for (const match of tail.matchAll(/\[\[(\w+)/g)) {
    const rest = tail.slice(match.index)
    const name = mapTextBlockToolName(match[1])
    const isToolName = TEXT_BLOCK_TOOL_NAMES.has(match[1].toLowerCase())
    const opening = OPENING_TAG.exec(rest)
    // Read first: an answer may hold a `[[link]]`, whose end is not the tag's.
    const finalAnswer = name === FINAL_ANSWER_TOOL ? unfinishedFinalAnswer(rest) : undefined
    if (finalAnswer !== undefined) return { name, startIndex: from + match.index, finalAnswer }
    const unfinished = opening
      ? opening[1] !== '' || isToolName
      : lastTagEnd < match.index && (OPENING_TAG_IN_PARAMS.test(rest) || (isToolName && OPENING_TAG_WITHOUT_PARAMS.test(rest)))
    if (unfinished) return { name, startIndex: from + match.index }
  }
  return null
}

/** The reply without the call it was still writing when it was cut off. */
export function stripUnfinishedTextBlock(response: string): string {
  const unfinished = findUnfinishedTextBlock(response)
  return unfinished ? response.slice(0, unfinished.startIndex).trimEnd() : response
}
