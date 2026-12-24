/**
 * @jest-environment jsdom
 *
 * `buildToolHierarchy`, `collectGroupIds`, `makeSubgroupPattern` (`lib/ui/tool-settings`).
 */

import { buildToolHierarchy, collectGroupIds, makeSubgroupPattern } from '@/lib/ui/tool-settings'
import type { AvailableTool } from '@/lib/api/contract/responses/tools'
import type { ToolGroup } from '@/lib/ui/tool-settings'

describe('buildToolHierarchy', () => {
  const tool = (id: string, more: Partial<AvailableTool> = {}) =>
    ({ id, name: id, description: '', source: 'plugin', ...more }) as AvailableTool

  it('gives a plugin tool that names no plugin a group no pattern is promised for', () => {
    const [group] = buildToolHierarchy([tool('orrery', { subgroupId: 'brass' })])
    expect(group).toMatchObject({ id: 'plugin:orrery', type: 'plugin', subgroups: [] })
    expect(group.pluginName).toBeUndefined()
    expect(group.tools.map(({ id }) => id)).toEqual(['orrery'])
  })

  it('gives a named plugin its name and its subgroups', () => {
    const [group] = buildToolHierarchy([tool('read', { pluginName: 'mcp', subgroupId: 'fs' }), tool('ping', { pluginName: 'mcp' })])
    expect(group).toMatchObject({ pluginName: 'mcp', subgroups: [{ id: 'fs', pluginName: 'mcp' }] })
    expect(group.tools.map(({ id }) => id)).toEqual(['ping'])
  })
})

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
