/**
 * Which tool results the whole room may read.
 *
 * A character's tool result is **private unless this module says otherwise**:
 * the caller's seat and the operator read it, and no other character is sent
 * it. The list names the public ones, so a new tool, a plugin's or an MCP
 * server's leaks nothing for want of an entry. Most tools whose effect the room
 * should know of tell it themselves (a whisper, a letter, a worn garment, a
 * document write, a custom tool's outcome), to the audience that is right for
 * it; the tool's own row beside that would say it again to everyone, and the
 * row carries the call's arguments.
 *
 * Two readers. `computeToolMessageTargets` stamps the audience on a row as it
 * is saved. {@link isUnmarkedPrivateToolRow} is for rows saved before 5.1, when
 * every tool but the document reads, `search` and `read_conversation` was
 * public: the visibility filter asks it, so an old chat keeps the same rule.
 *
 * Pure: no logger, no repositories.
 *
 * @module tools/tool-result-audience
 */

/**
 * Tools whose result is the room's: something that happens at the table, or
 * public material nobody else announces.
 */
const PUBLIC_RESULT_TOOLS: ReadonlySet<string> = new Set([
  // A roll on the table, and pictures put in front of everyone.
  'rng',
  'generate_image',
  'show_image',
  // The web is nobody's secret, and one fetch serves the whole table.
  'search_web',
  'curl',
  // The chat's own terminals.
  'terminal_list',
  'terminal_read',
])

/**
 * Document reads: private too, unless the chat shares its characters' vaults
 * (`allowCrossCharacterVaultReads`).
 */
const VAULT_READ_TOOLS: ReadonlySet<string> = new Set([
  'doc_read_file',
  'doc_list_files',
  'doc_grep',
  'doc_read_heading',
  'doc_read_frontmatter',
  'doc_read_blob',
  'doc_list_blobs',
  'doc_open_document',
])

/** Who a tool's result is for, before the chat's own settings are asked. */
export type ToolResultAudience = 'public' | 'private' | 'vault-read'

/**
 * `state` is shared by the chat, its project or the instance, except the group
 * tier, which only the group's members may read. A fetch with no tier named
 * answers with every tier merged, the caller's groups included.
 */
function stateAudience(args: unknown): ToolResultAudience {
  const { context, operation } = (args && typeof args === 'object' ? args : {}) as { context?: unknown; operation?: unknown }
  if (context === 'chat' || context === 'project' || context === 'general') return 'public'
  if (context === undefined && (operation === 'set' || operation === 'delete')) return 'public'
  return 'private'
}

/** The audience of one call's result, by the tool's name and the call's arguments. */
export function toolResultAudience(toolName: string, args?: unknown): ToolResultAudience {
  if (toolName === 'state') return stateAudience(args)
  if (VAULT_READ_TOOLS.has(toolName)) return 'vault-read'
  return PUBLIC_RESULT_TOOLS.has(toolName) ? 'public' : 'private'
}

/** What the visibility filter knows of a row. */
interface ToolRow {
  role?: string | null
  content?: string | null
  participantId?: string | null
  targetParticipantIds?: string[] | null
  systemSender?: string | null
}

/**
 * Whether a stored row is a character's private tool result that carries no
 * targets. Rows saved now always carry them; this answers for older ones.
 *
 * - A row with no seat, or one a Staff member signs, is the operator's own run
 *   or an automatic roll, and is as public as it was made.
 * - A document read with no targets was saved while the chat shared its vaults,
 *   when it was meant for everyone, so it stays public.
 * - A row whose content cannot be read counts as private.
 */
export function isUnmarkedPrivateToolRow(row: ToolRow): boolean {
  if (row.role !== 'TOOL' || !row.participantId || row.systemSender) return false
  if (row.targetParticipantIds && row.targetParticipantIds.length > 0) return false
  try {
    const stored = JSON.parse(row.content ?? '') as { toolName?: unknown; tool?: unknown; arguments?: unknown } | null
    const name = stored?.toolName ?? stored?.tool
    return typeof name !== 'string' || toolResultAudience(name, stored?.arguments) === 'private'
  } catch {
    return true
  }
}
