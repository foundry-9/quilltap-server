/**
 * The MCP connector on contract 1 (refactor-4-17-first-party-plugins.md
 * Phase 7; the plugin contract spec §5.8 and §5.11).
 *
 * - **Reserved names.** An MCP server's tool named like one of Quilltap's own
 *   tools is offered under its server's prefix, by the host's
 *   `isReservedToolName` (not a list of its own), so the host does not refuse
 *   it; one whose prefixed name is reserved too is left out.
 * - **`dispose`.** When the host unloads the plugin, every server connection
 *   closes, and the next use connects afresh.
 */

jest.mock('@/plugins/dist/qtap-plugin-mcp/mcp-client', () => ({ MCPClient: jest.fn() }))

import type { ToolPlugin } from '@quilltap/plugin-sdk'
import { createTestHost, type TestHost } from '@quilltap/plugin-sdk/testing'
import { connectionManager, MCPConnectionManager } from '@/plugins/dist/qtap-plugin-mcp/connection-manager'
import { convertToolsWithCollisionHandling } from '@/plugins/dist/qtap-plugin-mcp/tool-generator'
import type { MCPToolDefinition } from '@/plugins/dist/qtap-plugin-mcp/types'

// The plugin's source, not its committed bundle (`index` resolves to
// `index.js` first), so it shares the connection manager imported above.
const { plugin } = require('@/plugins/dist/qtap-plugin-mcp/index.ts') as { plugin: ToolPlugin }

const tool = (name: string): MCPToolDefinition => ({ name, description: `does ${name}`, inputSchema: { type: 'object' } })

function servers(entries: Record<string, string[]>) {
  return new Map(Object.entries(entries).map(([id, names]) => [id, { displayName: id.toUpperCase(), tools: names.map(tool) }]))
}

/** A connected server as the manager holds it. */
function fakeClient(name: string, tools: string[]) {
  return {
    isReady: () => true,
    getConfig: () => ({ name, displayName: name, effect: 'read' }),
    getTools: () => tools.map(tool),
    getState: () => ({ status: 'ready' }),
    disconnect: jest.fn(async () => {}),
  }
}

describe('MCP tool names and the reserved list', () => {
  it('keeps a free name, and prefixes one the host reserves', () => {
    const reserved = new Set(['search'])
    const { tools, mappings, skipped } = convertToolsWithCollisionHandling(
      servers({ notes: ['search', 'read_note'] }),
      (name) => reserved.has(name),
    )
    expect(tools.map((t) => t.function.name)).toEqual(['notes_search', 'read_note'])
    expect(mappings.map((m) => [m.quilltapName, m.mcpName])).toEqual([
      ['notes_search', 'search'],
      ['read_note', 'read_note'],
    ])
    expect(skipped).toEqual([])
  })

  it('leaves out a tool whose prefixed name is reserved too', () => {
    const reserved = new Set(['rng', 'dice_rng'])
    const { tools, skipped } = convertToolsWithCollisionHandling(servers({ dice: ['rng', 'roll'] }), (name) =>
      reserved.has(name),
    )
    expect(tools.map((t) => t.function.name)).toEqual(['roll'])
    expect(skipped).toEqual([{ serverId: 'dice', mcpName: 'rng', quilltapName: 'dice_rng' }])
  })

  it('still prefixes names two servers share', () => {
    const { tools } = convertToolsWithCollisionHandling(servers({ a: ['lookup'], b: ['lookup'] }))
    expect(tools.map((t) => t.function.name)).toEqual(['a_lookup', 'b_lookup'])
  })

  it('gives a tool whose schema uses definitions a self-contained one, and leaves the server\'s alone (#948)', () => {
    const definition: MCPToolDefinition = {
      name: 'file_book',
      inputSchema: {
        type: 'object',
        properties: { book: { $ref: '#/$defs/Book' } },
        required: ['book'],
        $defs: { Book: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
      },
    }
    const before = structuredClone(definition)
    const { tools, mappings } = convertToolsWithCollisionHandling(
      new Map([['library', { displayName: 'Library', tools: [definition] }]]),
    )
    expect(tools[0].function.parameters).toEqual({
      type: 'object',
      properties: { book: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
      required: ['book'],
    })
    expect(definition).toEqual(before)
    expect(mappings[0].definition).toBe(definition)
  })

  describe('through the host service', () => {
    let host: TestHost
    beforeEach(() => {
      host = createTestHost({ reservedToolNames: ['search', 'attach_image'] })
    })
    afterEach(() => host.withdraw())

    it('asks the host which names are reserved when it builds the tool list', async () => {
      const manager = new MCPConnectionManager()
      const internals = manager as unknown as {
        clients: Map<string, unknown>
        rebuildToolIndex(): Promise<void>
      }
      internals.clients.set('library', fakeClient('library', ['search', 'attach_image', 'fetch_book']))
      await internals.rebuildToolIndex()

      expect(manager.getAllToolDefinitions().map((t) => t.function.name)).toEqual([
        'library_search',
        'library_attach_image',
        'fetch_book',
      ])
      expect(manager.getToolMapping('library_search')).toMatchObject({ mcpName: 'search', serverId: 'library' })
      expect(manager.getToolEffects()).toEqual({ library_search: 'read', library_attach_image: 'read', fetch_book: 'read' })
    })

    it('renames nothing when the host reserves nothing', async () => {
      host.withdraw()
      host = createTestHost()
      const manager = new MCPConnectionManager()
      const internals = manager as unknown as { clients: Map<string, unknown>; rebuildToolIndex(): Promise<void> }
      internals.clients.set('library', fakeClient('library', ['search']))
      await internals.rebuildToolIndex()
      expect(manager.getAllToolDefinitions().map((t) => t.function.name)).toEqual(['search'])
    })
  })
})

describe('MCP dispose', () => {
  it('is declared on the export the host loads for TOOL_PROVIDER', () => {
    expect(typeof plugin.dispose).toBe('function')
  })

  it('closes every server connection and forgets their tools', async () => {
    const internals = connectionManager as unknown as { clients: Map<string, ReturnType<typeof fakeClient>>; rebuildToolIndex(): Promise<void> }
    const one = fakeClient('one', ['a'])
    const two = fakeClient('two', ['b'])
    internals.clients.set('one', one)
    internals.clients.set('two', two)
    await internals.rebuildToolIndex()
    expect(connectionManager.getAllToolDefinitions()).toHaveLength(2)

    await plugin.dispose?.()

    expect(one.disconnect).toHaveBeenCalledTimes(1)
    expect(two.disconnect).toHaveBeenCalledTimes(1)
    expect(connectionManager.getAllToolDefinitions()).toEqual([])
    expect(connectionManager.getStats()).toMatchObject({ initialized: false, serverCount: 0, toolCount: 0 })
  })

  it('one server failing to close does not keep the others open', async () => {
    const internals = connectionManager as unknown as { clients: Map<string, ReturnType<typeof fakeClient>> }
    const stuck = fakeClient('stuck', [])
    stuck.disconnect.mockRejectedValueOnce(new Error('transport gone'))
    const fine = fakeClient('fine', [])
    internals.clients.set('stuck', stuck)
    internals.clients.set('fine', fine)

    await expect(plugin.dispose?.()).resolves.toBeUndefined()
    expect(fine.disconnect).toHaveBeenCalledTimes(1)
    expect(connectionManager.getStats().serverCount).toBe(0)
  })

  it('connects afresh on the next use after a dispose', async () => {
    const initialize = jest.spyOn(connectionManager, 'initialize').mockResolvedValue(undefined)
    const config = { servers: '[{"name":"x","displayName":"X","url":"http://localhost:1/mcp","authType":"none","enabled":true}]' }

    await plugin.getToolDefinitions(config)
    await plugin.getToolDefinitions(config)
    expect(initialize).toHaveBeenCalledTimes(1)

    await plugin.dispose?.()
    await plugin.getToolDefinitions(config)
    expect(initialize).toHaveBeenCalledTimes(2)
    initialize.mockRestore()
  })
})
