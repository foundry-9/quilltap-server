/**
 * What a tool call's card says: the result read from a TOOL message's content,
 * the wardrobe and Inventory notices, each tool's name and glyph, and the
 * request and the response as text. DISPLAY ONLY. Pure.
 *
 * @module lib/ui/salon/tool-message
 */

import { parseJsonOr } from '@/lib/utils/safe-json'
import { truncateText } from '@/lib/utils/truncate-text'

export interface ToolResult {
  tool?: string
  toolName?: string
  initiatedBy?: 'user' | 'character'
  /** Display name for the operator on user-initiated runs (e.g., "Charles"). */
  operatorName?: string
  /** Whether this run was launched as a private whisper from Prospero. */
  private?: boolean
  /** When true, another message is the run's single visible artifact (e.g. the
   *  Pascal bubble for `run_custom`) and this TOOL row renders nothing. The
   *  message still persists for tool-call threading. */
  delegatedDisplay?: boolean
  success?: boolean
  /** Result can be a string or object (for backwards compatibility with older RNG results) */
  result?: string | Record<string, unknown>
  arguments?: Record<string, unknown>
  provider?: string
  model?: string
  prompt?: string
  images?: Array<{ id: string; filename: string }>
}

/** Wardrobe tool names that should show an action notice */
const WARDROBE_ACTION_TOOLS = new Set([
  'wardrobe_wear',
  'wardrobe_take_off',
  'wardrobe_rollback',
  'wardrobe_create',
  'wardrobe_update',
  'wardrobe_archive',
])

/**
 * Build a human-readable wardrobe action summary from tool result data.
 * Returns null if the tool is not a wardrobe action tool or wasn't successful.
 */
export function buildWardrobeActionSummary(toolData: ToolResult): { label: string; lines: string[] } | null {
  if (!toolData.success || !toolData.toolName || !WARDROBE_ACTION_TOOLS.has(toolData.toolName)) {
    return null
  }

  const result = toolData.result as Record<string, unknown> | undefined
  if (!result || typeof result !== 'object') return null

  const lines: string[] = []

  if (toolData.toolName === 'wardrobe_wear' || toolData.toolName === 'wardrobe_take_off') {
    const operations = (result.operations as Array<{ effect_summary?: string; error?: string }> | undefined) ?? []
    const coverageSummary = result.coverage_summary as string | undefined

    for (const op of operations) {
      if (op.effect_summary) lines.push(op.effect_summary)
    }
    if (coverageSummary) lines.push(coverageSummary)

    return lines.length > 0 ? { label: 'Wardrobe', lines } : null
  }

  if (toolData.toolName === 'wardrobe_rollback') {
    const restored = result.restored_index as number | undefined
    if (typeof restored !== 'number') return null
    lines.push(`Returned to outfit ${restored}.`)
    const skipped = (result.skipped as Array<{ title?: string | null; item_id?: string; reason?: string }> | undefined) ?? []
    for (const item of skipped) {
      const name = item.title ?? item.item_id ?? 'An item'
      lines.push(`${name} could not be put back on (${item.reason === 'archived' ? 'archived' : 'no longer exists'}).`)
    }
    const unverified = (result.unverified_item_ids as string[] | undefined) ?? []
    if (unverified.length > 0) {
      const what = unverified.length === 1 ? 'One item was' : `${unverified.length} items were`
      lines.push(`${what} put back on without being found: part of the wardrobe could not be read just now.`)
    }
    const coverageSummary = result.coverage_summary as string | undefined
    if (coverageSummary) lines.push(coverageSummary)
    return { label: 'Wardrobe', lines }
  }

  if (toolData.toolName === 'wardrobe_create') {
    const title = result.title as string | undefined
    const equipped = result.equipped as boolean | undefined
    const recipientName = result.recipient_name as string | undefined

    if (recipientName) {
      lines.push(`Gifted "${title}" to ${recipientName}.`)
      if (equipped) {
        lines.push(`${recipientName} put it on immediately.`)
      }
    } else if (title) {
      if (equipped) {
        lines.push(`Created and equipped "${title}".`)
      } else {
        lines.push(`Created "${title}" and added it to the wardrobe.`)
      }
    }

    return lines.length > 0 ? { label: 'Wardrobe', lines } : null
  }

  if (toolData.toolName === 'wardrobe_update') {
    const title = result.title as string | undefined
    if (title) lines.push(`Updated "${title}".`)
    return lines.length > 0 ? { label: 'Wardrobe', lines } : null
  }

  if (toolData.toolName === 'wardrobe_archive') {
    const title = result.title as string | undefined
    if (title) lines.push(`Archived "${title}" (a human can restore it).`)
    return lines.length > 0 ? { label: 'Wardrobe', lines } : null
  }

  return null
}

/** Inventory tool names that should show an action notice */
const INVENTORY_ACTION_TOOLS = new Set([
  'inventory_equip',
  'inventory_unequip',
  'inventory_pick_up', // retired (folded into inventory_equip); kept so older chats still show it
  'inventory_create',
  'inventory_update',
  'inventory_archive',
  'inventory_give',
])

type InventorySummaryRow = { name?: string; title?: string | null }

function inventoryRowLabel(row: InventorySummaryRow | undefined): string | null {
  if (!row) return null
  return row.title?.trim() || row.name || null
}

/** "a magic bow" for an untitled object, "Excalibur" for a titled one. */
function withArticle(row: InventorySummaryRow): string {
  if (row.title?.trim()) return row.title.trim()
  const name = row.name ?? 'object'
  return /^[aeiou]/i.test(name) ? `an ${name}` : `a ${name}`
}

/**
 * Build a human-readable Inventory action summary from tool result data, one
 * line per tool ("Equipped Excalibur.", "Picked up a magic bow.", "Handed the
 * lantern to Marcus."). Null when not an Inventory action or not successful.
 */
export function buildInventoryActionSummary(toolData: ToolResult): { label: string; lines: string[] } | null {
  if (!toolData.success || !toolData.toolName || !INVENTORY_ACTION_TOOLS.has(toolData.toolName)) {
    return null
  }
  const result = toolData.result as Record<string, unknown> | undefined
  if (!result || typeof result !== 'object') return null
  const lines: string[] = []
  const item = result.item as InventorySummaryRow | undefined
  const label = inventoryRowLabel(item)

  switch (toolData.toolName) {
    case 'inventory_equip': {
      const names = ((result.equipped as InventorySummaryRow[] | undefined) ?? []).map(inventoryRowLabel).filter(Boolean)
      if (names.length > 0) lines.push(`Equipped ${names.join(', ')}.`)
      break
    }
    case 'inventory_unequip': {
      const names = ((result.unequipped as InventorySummaryRow[] | undefined) ?? []).map(inventoryRowLabel).filter(Boolean)
      if (names.length > 0) lines.push(`Set down ${names.join(', ')}.`)
      break
    }
    case 'inventory_pick_up':
      if (item) lines.push(`Picked up ${withArticle(item)}${result.equipped ? ' and equipped it' : ''}.`)
      break
    case 'inventory_create':
      if (label) lines.push(`Made "${label}"${result.equipped ? ' and equipped it' : ''}.`)
      break
    case 'inventory_update':
      if (label) lines.push(`Updated "${label}".`)
      break
    case 'inventory_archive':
      if (label) lines.push(result.archived ? `Put away "${label}".` : `Restored "${label}".`)
      break
    case 'inventory_give': {
      const recipient = (result.recipient as { name?: string } | undefined)?.name
      if (item && recipient) lines.push(`Handed ${item.title?.trim() || `the ${item.name ?? 'object'}`} to ${recipient}.`)
      break
    }
  }
  return lines.length > 0 ? { label: 'Inventory', lines } : null
}

/** Display name and emoji for each built-in tool's card; anything unlisted shows its id and a gear. */
export const TOOL_INFO: Record<string, { displayName: string; icon: string }> = {
  generate_image: {
    displayName: 'Image Generation',
    icon: '🎨',
  },
  search: {
    displayName: 'Search',
    icon: '🧠',
  },
  search_web: {
    displayName: 'Web Search',
    icon: '🔍',
  },
  project_info: {
    displayName: 'Project Info',
    icon: '📋',
  },
  rng: {
    displayName: 'Random Number Generator',
    icon: '🎲',
  },
  edit_custom_tool: {
    displayName: 'Edit Custom Tool',
    icon: '🎲',
  },
  state: {
    displayName: 'State Manager',
    icon: '🗃️',
  },
  help_search: {
    displayName: 'Help Search',
    icon: '📖',
  },
  help_settings: {
    displayName: 'Settings Reader',
    icon: '⚙️',
  },
  help_navigate: {
    displayName: 'Navigation',
    icon: '🧭',
  },
  wardrobe_list: {
    displayName: 'Wardrobe',
    icon: '👗',
  },
  wardrobe_read: {
    displayName: 'Wardrobe Item',
    icon: '👗',
  },
  wardrobe_wear: {
    displayName: 'Put On',
    icon: '👗',
  },
  wardrobe_take_off: {
    displayName: 'Take Off',
    icon: '👗',
  },
  wardrobe_rollback: {
    displayName: 'Earlier Outfit',
    icon: '👗',
  },
  wardrobe_history: {
    displayName: 'Outfit History',
    icon: '👗',
  },
  wardrobe_create: {
    displayName: 'New Wardrobe Item',
    icon: '🧵',
  },
  wardrobe_update: {
    displayName: 'Edit Wardrobe Item',
    icon: '🧵',
  },
  wardrobe_archive: {
    displayName: 'Archive Wardrobe Item',
    icon: '🧵',
  },
  read_memory: {
    displayName: 'Read Memory',
    icon: '🧠',
  },
  edit_memory: {
    displayName: 'Edit Memory',
    icon: '🧠',
  },
  inventory_list: {
    displayName: 'Inventory',
    icon: '🎒',
  },
  inventory_read: {
    displayName: 'Inspect Object',
    icon: '🎒',
  },
  inventory_equip: {
    displayName: 'Equip',
    icon: '🎒',
  },
  inventory_unequip: {
    displayName: 'Set Down',
    icon: '🎒',
  },
  inventory_pick_up: {
    displayName: 'Pick Up',
    icon: '🎒',
  },
  inventory_create: {
    displayName: 'New Object',
    icon: '🎒',
  },
  inventory_update: {
    displayName: 'Edit Object',
    icon: '🎒',
  },
  inventory_archive: {
    displayName: 'Put Away Object',
    icon: '🎒',
  },
  inventory_give: {
    displayName: 'Give Object',
    icon: '🎒',
  },
}

/**
 * Get preview text from content (first line, truncated)
 */
export function getPreviewText(content: string, maxLength: number = 80): string {
  const firstLine = content.split('\n')[0] || ''
  return truncateText(firstLine, maxLength, { ellipsis: '...' })
}

/**
 * Format tool arguments/prompt for display
 */
export function formatRequestContent(toolData: ToolResult): string {
  if (toolData.prompt) {
    return toolData.prompt
  }
  return JSON.stringify(toolData.arguments || {}, null, 2)
}

/**
 * Format tool result for display
 */
export function formatResultContent(toolData: ToolResult): string {
  if (!toolData.result) return ''

  // Handle result as string or object (backwards compatibility)
  const resultString = typeof toolData.result === 'object'
    ? (toolData.result as Record<string, unknown>).formattedText as string
      || JSON.stringify(toolData.result, null, 2)
    : toolData.result

  // Pretty-printed when it is JSON (which never parses to undefined), else as it stands
  const parsed = parseJsonOr<unknown>(resultString, undefined)
  return parsed === undefined ? resultString : JSON.stringify(parsed, null, 2)
}

/** An attachment path as an absolute app URL (stored paths may lack the leading slash). */
export function normalizePath(filepath: string): string {
  return filepath.startsWith('/') ? filepath : `/${filepath}`
}

/** What a TOOL message's content says, or a failed "unknown" run when it cannot be read. */
export function readToolResult(content: string): ToolResult {
  try {
    const parsed = JSON.parse(content)
    // Handle both old format (toolName) and new format (tool)
    return {
      ...parsed,
      toolName: parsed.toolName || parsed.tool || 'unknown',
    }
  } catch {
    // If parsing fails, use defaults
    return {
      toolName: 'unknown',
      success: false,
      result: 'Unable to parse tool result',
    }
  }
}

/** What a call still under way is called in a reply that is arriving; any other goes by its id. */
export const PENDING_TOOL_NAMES: Record<string, string> = {
  'generate_image': 'Image Generation',
  'search': 'Search',
  'search_web': 'Web Search',
}
