/**
 * Tool budget — the one place a tool slate is cut to fit a model's window.
 *
 * Tool schemas ride beside the message array and count against the same
 * context window. A full slate is about 15,000 tokens, which is nothing to a
 * 200,000-token model and nearly twice the whole window of an 8,192-token
 * one (#770). A slate is therefore given a share of the model's input budget
 * (`toolSchemas` from `getRecommendedContextAllocation`), and when the tools
 * a seat holds cost more than that, the slate is cut by one fixed rule:
 *
 *   Tools are taken in order of importance ({@link TOOL_BUDGET_ORDER}: group
 *   by group, and within a group in the order written there), and each one
 *   that still fits the budget is kept. The first group that does not fit
 *   whole is the last one drawn from.
 *
 * A slate that fits is returned untouched, so a model with a large window
 * never sees a difference. `buildTools` is the only caller: the cut is made
 * before the tool offer is taken, so the system prompt's tool notes, the
 * executor's permit and the schemas sent all describe the same slate.
 *
 * @module tools/tool-budget
 */

import { countToolSchemaTokens } from '@/lib/tokens/token-counter'
import type { Provider } from '@/lib/schemas/types'

/**
 * The built-in tools in the order they are kept when a slate must be cut:
 * group by group, and within a group in the order written here. The order a
 * slate arrives in is alphabetical, which is no measure of importance, so it
 * decides nothing among listed tools.
 *
 * - Group 0: what a turn most needs. The agent-mode final answer, without
 *   which such a turn cannot end; then search, the character's way to its
 *   own memories; then a private aside in a shared room. Search is ahead of
 *   the aside on purpose (owner decision, 2026-12-19): the two together are
 *   just over an 8,192-token model's budget, and search is the one to keep.
 * - Group 1: play. Dice first, then chat state, getting dressed, and
 *   handling what is carried.
 * - Group 2: reaching out of the scene: pictures, the web, the post, the
 *   project.
 * - Group 3: reading and record-keeping. A tool named nowhere here (a
 *   plugin's, an MCP server's) joins this group after the listed ones, in
 *   slate order.
 * - Group 4: authoring and housekeeping: writing documents, making or
 *   retiring garments and items, help, terminals.
 *
 * Every name is a built-in tool's, and none appears twice
 * (`tool-budget.test.ts` holds both).
 */
export const TOOL_BUDGET_ORDER: ReadonlyArray<ReadonlyArray<string>> = [
  ['submit_final_response', 'search', 'whisper'],
  [
    'rng',
    'state',
    'wardrobe_wear',
    'wardrobe_take_off',
    'wardrobe_list',
    'inventory_list',
    'inventory_equip',
    'inventory_unequip',
    'inventory_give',
    'run_custom',
  ],
  [
    'generate_image',
    'search_web',
    'ask_carina',
    'request_full_context',
    'send_mail',
    'list_mail',
    'read_mail',
    'project_info',
    'wardrobe_read',
    'inventory_read',
    'theme_propose',
    'theme_read_draft',
  ],
  [
    'read_conversation',
    'read_memory',
    'self_inventory',
    'doc_read_file',
    'doc_list_files',
    'doc_grep',
    'doc_read_heading',
    'doc_read_frontmatter',
    'find_documents',
    'list_documents',
    'log_read',
    'log_grep',
    'log_create_entry',
    'upsert_annotation',
    'theme_lookup_tokens',
    'theme_lookup_hooks',
    'theme_check_contrast',
  ],
  [
    'edit_memory',
    'wardrobe_create',
    'wardrobe_update',
    'wardrobe_archive',
    'wardrobe_rollback',
    'wardrobe_history',
    'inventory_create',
    'inventory_update',
    'inventory_archive',
    'doc_write_file',
    'doc_str_replace',
    'doc_insert_text',
    'doc_update_frontmatter',
    'doc_update_heading',
    'doc_move_file',
    'doc_copy_file',
    'doc_delete_file',
    'doc_create_folder',
    'doc_delete_folder',
    'doc_open_document',
    'doc_focus',
    'keep_image',
    'list_images',
    'show_image',
    'describe_image',
    'edit_custom_tool',
    'help_search',
    'help_settings',
    'help_navigate',
    'terminal_list',
    'terminal_read',
  ],
]

/** Each listed tool's group (lower is kept first). */
export const TOOL_BUDGET_RANK: Readonly<Record<string, number>> = Object.fromEntries(
  TOOL_BUDGET_ORDER.flatMap((group, rank) => group.map(name => [name, rank])),
)

/** Each listed tool's place within its group. */
const TOOL_BUDGET_PLACE: Readonly<Record<string, number>> = Object.fromEntries(
  TOOL_BUDGET_ORDER.flatMap(group => group.map((name, place) => [name, place])),
)

/** The rank of a tool the table does not name (plugin and MCP tools). */
export const UNLISTED_TOOL_BUDGET_RANK = 3

export interface FittedTools<T> {
  /** The tools kept, in the order they were given. */
  kept: T[]
  /** Names of the tools left out, in the order they were given. */
  withheld: string[]
  /** Estimated tokens of the whole slate as given. */
  requestedTokens: number
  /** Estimated tokens of the slate kept. */
  keptTokens: number
}

function nameOf(tool: unknown): string | undefined {
  const toolObj = tool as { function?: { name?: string }; name?: string }
  return toolObj.function?.name || toolObj.name
}

/**
 * Cut a provider-shaped tool list to a token budget (see the module doc for
 * the rule). A slate within the budget comes back whole.
 */
export function fitToolsToBudget<T>(
  tools: readonly T[],
  budgetTokens: number,
  provider?: Provider,
): FittedTools<T> {
  const requestedTokens = countToolSchemaTokens(tools, provider)
  if (requestedTokens <= budgetTokens) {
    return { kept: [...tools], withheld: [], requestedTokens, keptTokens: requestedTokens }
  }

  const ranked = tools
    .map((tool, index) => {
      const name = nameOf(tool) ?? ''
      return {
        index,
        rank: TOOL_BUDGET_RANK[name] ?? UNLISTED_TOOL_BUDGET_RANK,
        // An unlisted tool follows every listed one of its group.
        place: TOOL_BUDGET_PLACE[name] ?? Number.MAX_SAFE_INTEGER,
        tokens: countToolSchemaTokens([tool], provider),
      }
    })
    .sort((a, b) => a.rank - b.rank || a.place - b.place || a.index - b.index)

  const keptIndexes = new Set<number>()
  let spent = 0
  // The first group with a tool left out is the last group drawn from: a
  // smaller tool of the same group may still take the room, but a scrap from
  // a lower group (the mail list without the mail reader) is not worth it.
  let lastGroup = Number.POSITIVE_INFINITY
  for (const entry of ranked) {
    if (entry.rank > lastGroup) break
    if (spent + entry.tokens > budgetTokens) {
      lastGroup = entry.rank
      continue
    }
    keptIndexes.add(entry.index)
    spent += entry.tokens
  }

  const kept = tools.filter((_, index) => keptIndexes.has(index))
  const withheld = tools
    .filter((_, index) => !keptIndexes.has(index))
    .map(tool => nameOf(tool) ?? 'unknown')
  return { kept, withheld, requestedTokens, keptTokens: countToolSchemaTokens(kept, provider) }
}
