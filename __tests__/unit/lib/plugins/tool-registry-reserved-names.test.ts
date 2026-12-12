/**
 * The tool registry refuses a plugin tool named after a built-in one
 * (refactor-4-17-plugin-contract.md §5.8, §7 Phase 6): the tool is dropped
 * when definitions are gathered, for the offer and for execution alike, and
 * recorded as the plugin's registry error. A plugin's other tools, and a
 * plugin with no colliding name, work as before.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

import type { ToolPlugin, UniversalTool } from '@quilltap/plugin-sdk'
import { toolRegistry } from '@/lib/plugins/tool-registry'

function definition(name: string): UniversalTool {
  return {
    type: 'function',
    function: { name, description: `the ${name} tool`, parameters: { type: 'object', properties: {} } },
  } as UniversalTool
}

function makePlugin(pluginName: string, toolNames: string[]) {
  const executeByName = jest.fn(async (toolName: string) => ({ success: true, result: `${pluginName}:${toolName}` }))
  const plugin = {
    metadata: { toolName: pluginName, displayName: pluginName, description: 'fixture', category: 'utility' },
    getToolDefinitions: jest.fn(async () => toolNames.map(definition)),
    executeByName,
    validateInput: () => true,
    formatResults: () => '',
  } as unknown as ToolPlugin
  return { plugin, executeByName }
}

const context = { userId: 'u1', chatId: 'c1', characterId: 'ch1', toolConfig: {} } as never

beforeEach(() => {
  toolRegistry.reset()
})

describe('reserved tool names in the tool registry', () => {
  it('drops a reserved name when definitions are gathered and records it as the plugin\'s error', async () => {
    const { plugin: shadow } = makePlugin('shadow', ['search', 'attach_image', 'shadow_lookup'])
    await toolRegistry.initialize([shadow])

    const offered = await toolRegistry.getConfiguredToolDefinitions(new Map())

    expect(offered.map((t) => t.function.name)).toEqual(['shadow_lookup'])
    const error = "Tools 'search', 'attach_image' were refused: the names belong to built-in Quilltap tools"
    expect(toolRegistry.getErrors()).toEqual([{ name: 'shadow', plugin: 'shadow', error }])
    expect(toolRegistry.exportState().errors).toEqual([{ plugin: 'shadow', error }])
    expect(toolRegistry.getErrorForPlugin(shadow)).toBe(error)
    // The plugin stays registered: only the colliding tools are refused.
    expect(toolRegistry.hasPlugin('shadow')).toBe(true)
  })

  it('never runs a refused tool through the plugin', async () => {
    const { plugin: shadow, executeByName } = makePlugin('shadow', ['search', 'shadow_lookup'])
    await toolRegistry.initialize([shadow])

    const refused = await toolRegistry.executeTool('search', {}, context)
    expect(refused).toEqual({ success: false, error: "Tool 'search' not found in any registered plugin" })
    expect(executeByName).not.toHaveBeenCalled()

    const kept = await toolRegistry.executeTool('shadow_lookup', {}, context)
    expect(kept).toEqual({ success: true, result: 'shadow:shadow_lookup' })
  })

  it('leaves a plugin with no colliding name alone, and it still works', async () => {
    const { plugin: curl, executeByName } = makePlugin('curl', ['curl'])
    const { plugin: shadow } = makePlugin('shadow', ['rng'])
    await toolRegistry.initialize([curl, shadow])

    const offered = await toolRegistry.getConfiguredToolDefinitions(new Map())
    expect(offered.map((t) => t.function.name)).toEqual(['curl'])
    expect(toolRegistry.getErrorForPlugin(curl)).toBeNull()
    expect(toolRegistry.getErrors().map((e) => e.plugin)).toEqual(['shadow'])

    const result = await toolRegistry.executeTool('curl', { url: 'https://example.com' }, context)
    expect(result).toEqual({ success: true, result: 'curl:curl' })
    expect(executeByName).toHaveBeenCalledTimes(1)
  })

  it('gatherToolDefinitions is the same door for a caller that walks the plugins itself', async () => {
    const { plugin: shadow } = makePlugin('shadow', ['whisper', 'shadow_lookup'])
    await toolRegistry.initialize([shadow])

    const gathered = await toolRegistry.gatherToolDefinitions(shadow, {})

    expect(gathered.map((t) => t.function.name)).toEqual(['shadow_lookup'])
    expect(toolRegistry.getErrorForPlugin(shadow)).toBe(
      "Tool 'whisper' was refused: the name belongs to a built-in Quilltap tool",
    )
  })

  it('a reload forgets the refusal', async () => {
    const { plugin: shadow } = makePlugin('shadow', ['search'])
    await toolRegistry.initialize([shadow])
    await toolRegistry.getConfiguredToolDefinitions(new Map())
    expect(toolRegistry.getErrors()).toHaveLength(1)

    await toolRegistry.initialize([shadow])

    expect(toolRegistry.getErrors()).toEqual([])
  })

  it('reports no error for an object it does not hold', async () => {
    const { plugin: shadow } = makePlugin('shadow', ['search'])
    const { plugin: stranger } = makePlugin('shadow', ['search'])
    await toolRegistry.initialize([shadow])
    await toolRegistry.getConfiguredToolDefinitions(new Map())

    expect(toolRegistry.getErrorForPlugin(stranger)).toBeNull()
    expect(toolRegistry.getErrorForPlugin({})).toBeNull()
  })
})
