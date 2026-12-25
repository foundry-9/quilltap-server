/**
 * @jest-environment jsdom
 *
 * `buildToolHierarchy` (`lib/ui/tool-settings`).
 */

import { buildToolHierarchy } from '@/lib/ui/tool-settings'
import type { AvailableTool } from '@/lib/api/contract/responses/tools'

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
