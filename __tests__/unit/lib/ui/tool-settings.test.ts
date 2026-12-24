/**
 * @jest-environment jsdom
 *
 * `collectGroupIds`, `makeSubgroupPattern` (`lib/ui/tool-settings`).
 */

import { collectGroupIds, makeSubgroupPattern } from '@/lib/ui/tool-settings'
import type { ToolGroup } from '@/lib/ui/tool-settings'

describe('collectGroupIds', () => {
  it('collects every group id and subgroup pattern', () => {
    const hierarchy: ToolGroup[] = [
      { id: 'built-in', displayName: 'Built-in', type: 'built-in', subgroups: [], tools: [] },
      {
        id: 'plugin:mcp',
        displayName: 'MCP',
        type: 'plugin',
        pluginName: 'mcp',
        subgroups: [{ id: 'server', displayName: 'Server', pluginName: 'mcp', tools: [] }],
        tools: [],
      },
    ]
    const { groupIds, subgroupIds } = collectGroupIds(hierarchy)
    expect([...groupIds]).toEqual(['built-in', 'plugin:mcp'])
    expect([...subgroupIds]).toEqual([makeSubgroupPattern('mcp', 'server')])
  })
})
