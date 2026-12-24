/**
 * The tool settings dialogs' model: the tools a chat or a project may switch
 * off, in their groups, the patterns that switch a whole group off, and why a
 * tool that is on was left out of the last turn. Pure.
 *
 * @module lib/ui/tool-settings
 */

import type { AvailableTool } from '@/lib/api/contract/responses/tools'

/**
 * Hierarchical structure for displaying tool groups
 */
export interface ToolGroup {
  id: string
  displayName: string
  type: 'built-in' | 'plugin'
  /**
   * The plugin whose pattern switches the whole group off. Absent on a built-in
   * group, and on the group of a plugin's tool that names no plugin: no pattern
   * reaches such a tool, so its group is switched tool by tool.
   */
  pluginName?: string
  subgroups: ToolSubgroup[]
  tools: AvailableTool[] // Tools without subgroup (direct children)
}

/**
 * Subgroup within a tool group (e.g., MCP server tools)
 */
export interface ToolSubgroup {
  id: string
  displayName: string
  pluginName: string
  tools: AvailableTool[]
}

/**
 * Checkbox state for tri-state checkboxes
 */
export type CheckState = 'checked' | 'unchecked' | 'indeterminate'

/** A list as a stable, comparable value (order and duplicates do not matter). */
export function sortedUnique(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort()
}

/**
 * Group pattern format:
 * - Plugin level: "plugin:{pluginName}"
 * - Subgroup level: "plugin:{pluginName}:subgroup:{subgroupId}"
 */
export function makePluginGroupPattern(pluginName: string): string {
  return `plugin:${pluginName}`
}

export function makeSubgroupPattern(pluginName: string, subgroupId: string): string {
  return `plugin:${pluginName}:subgroup:${subgroupId}`
}

/**
 * Determine the checkbox state for a group based on its children
 */
export function getGroupCheckState(
  enabledCount: number,
  totalCount: number
): CheckState {
  if (enabledCount === totalCount) return 'checked'
  if (enabledCount === 0) return 'unchecked'
  return 'indeterminate'
}

/**
 * Build hierarchical structure from flat tool list
 */
/**
 * Built-in tool categories that get their own group in the UI.
 * Tools with these categories are separated from the main "Built-in Tools" group.
 */
const BUILT_IN_CATEGORY_GROUPS: Record<string, string> = {
  documents: 'Document Editing',
  photos: 'Photo Albums',
  wardrobe: 'Wardrobe',
  inventory: 'Inventory',
  memory: 'The Commonplace Book',
  pascal: "Pascal's Custom Tools",
  log: 'The Log',
  shell: 'Workspace',
  help: 'Quilltap Help',
}

export function buildToolHierarchy(availableTools: AvailableTool[]): ToolGroup[] {
  const builtInTools: AvailableTool[] = []
  const builtInCategoryTools = new Map<string, AvailableTool[]>()
  const pluginGroups = new Map<string, {
    displayName: string
    /** Unset when the tools name no plugin. */
    pluginName?: string
    subgroups: Map<string, { displayName: string; tools: AvailableTool[] }>
    directTools: AvailableTool[]
  }>()

  for (const tool of availableTools) {
    if (tool.source === 'built-in') {
      // Check if this tool's category gets its own group
      if (tool.category && BUILT_IN_CATEGORY_GROUPS[tool.category]) {
        if (!builtInCategoryTools.has(tool.category)) {
          builtInCategoryTools.set(tool.category, [])
        }
        builtInCategoryTools.get(tool.category)!.push(tool)
      } else {
        builtInTools.push(tool)
      }
    } else if (tool.pluginName || tool.source === 'plugin') {
      // Use pluginName if available, fall back to tool id for ungrouped plugin tools
      const effectivePluginName = tool.pluginName || tool.id
      // Get or create plugin group
      if (!pluginGroups.has(effectivePluginName)) {
        pluginGroups.set(effectivePluginName, {
          displayName: effectivePluginName.charAt(0).toUpperCase() + effectivePluginName.slice(1),
          pluginName: tool.pluginName,
          subgroups: new Map(),
          directTools: [],
        })
      }
      const group = pluginGroups.get(effectivePluginName)!

      if (tool.pluginName && tool.subgroupId) {
        // Add to subgroup
        if (!group.subgroups.has(tool.subgroupId)) {
          group.subgroups.set(tool.subgroupId, {
            displayName: tool.subgroupDisplayName || tool.subgroupId,
            tools: [],
          })
        }
        group.subgroups.get(tool.subgroupId)!.tools.push(tool)
      } else {
        // Direct child of plugin, or a tool no subgroup pattern can reach
        group.directTools.push(tool)
      }
    }
  }

  // Convert to array structure
  const groups: ToolGroup[] = []

  // Add built-in tools group
  if (builtInTools.length > 0) {
    groups.push({
      id: 'built-in',
      displayName: 'Built-in Tools',
      type: 'built-in',
      subgroups: [],
      tools: builtInTools,
    })
  }

  // Add built-in category groups (e.g., "Document Editing")
  for (const [category, tools] of builtInCategoryTools) {
    const displayName = BUILT_IN_CATEGORY_GROUPS[category] || category
    groups.push({
      id: `built-in:${category}`,
      displayName,
      type: 'built-in',
      subgroups: [],
      tools,
    })
  }

  // Add plugin groups
  for (const [groupName, group] of pluginGroups) {
    const subgroups: ToolSubgroup[] = []
    for (const [subgroupId, subgroup] of group.subgroups) {
      subgroups.push({
        id: subgroupId,
        displayName: subgroup.displayName,
        pluginName: groupName,
        tools: subgroup.tools,
      })
    }

    // Try to get a better display name from the first tool's metadata
    let displayName = group.displayName
    const firstTool = group.directTools[0] || subgroups[0]?.tools[0]
    if (firstTool?.pluginName === 'mcp') {
      displayName = 'MCP Server Connector'
    }

    groups.push({
      id: `plugin:${groupName}`,
      displayName,
      type: 'plugin',
      ...(group.pluginName && { pluginName: group.pluginName }),
      subgroups,
      tools: group.directTools,
    })
  }

  return groups
}

/**
 * Every group id and subgroup pattern in a tool hierarchy, for expansion state.
 */
export function collectGroupIds(hierarchy: ToolGroup[]): { groupIds: Set<string>; subgroupIds: Set<string> } {
  const groupIds = new Set<string>()
  const subgroupIds = new Set<string>()
  for (const group of hierarchy) {
    groupIds.add(group.id)
    for (const subgroup of group.subgroups) {
      subgroupIds.add(makeSubgroupPattern(subgroup.pluginName, subgroup.id))
    }
  }
  return { groupIds, subgroupIds }
}

/**
 * Why a tool that is switched on was not offered on the last turn: the
 * answering model's context window had no room for it. Null when it was.
 */
export function describeNoRoom(tool: Pick<AvailableTool, 'withheldForRoom'>): string | null {
  const lostBy = tool.withheldForRoom
  if (!lostBy || lostBy.length === 0) return null
  const who = lostBy.map(({ characterName, modelName }) => `${characterName} (${modelName})`).join(', ')
  return `Left out of the last turn for ${who}: the model's context window had no room for it.`
}
