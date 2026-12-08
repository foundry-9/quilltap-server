/**
 * @jest-environment node
 *
 * The provider plugin kit, `defineProvider` in the SDK's `/runtime`
 * (refactor-4-17-first-party-plugins.md §5.6).
 *
 * It fills in the members every provider used to write by hand: the key
 * check, `text.createProvider`, the model list and the five tool hooks. A
 * member the spec gives wins over the derived one. The tool hooks for the
 * `anthropic` and `google` formats, which no moved provider uses yet, are
 * held to the hand-written hooks of the Anthropic and Google plugins on the
 * shared cases, so the kit is right before those plugins move (Phase 10).
 */

import path from 'node:path'
import type { ProviderPlugin, TextProvider } from '@quilltap/plugin-sdk'
import { defineProvider, type ProviderSpec } from '@quilltap/plugin-sdk/runtime'
import { adaptFlatProviderPlugin } from '@/lib/plugins/legacy-contract'
import { REPO_ROOT } from '../../helpers/source-tree'
import { runToolHooks } from '../../helpers/tool-hook-cases'

function fakeProvider(overrides: Partial<TextProvider> = {}): TextProvider {
  return {
    sendMessage: jest.fn(),
    streamMessage: jest.fn(),
    validateApiKey: jest.fn(async () => true),
    getAvailableModels: jest.fn(async () => ['live-a', 'live-b']),
    ...overrides,
  } as unknown as TextProvider
}

function spec(overrides: Partial<ProviderSpec> = {}, provider: (baseUrl?: string) => TextProvider = () => fakeProvider()): ProviderSpec {
  return {
    pluginName: 'qtap-plugin-kit-test',
    metadata: { providerName: 'KIT', displayName: 'Kit', description: 'A kit-built provider', abbreviation: 'KIT' },
    config: { requiresApiKey: true, requiresBaseUrl: false },
    provider,
    text: {
      capabilities: { webSearch: false, toolUse: true },
      attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' },
      tools: { format: 'openai' },
    },
    ...overrides,
  }
}

describe('defineProvider', () => {
  describe('the plugin it returns', () => {
    it('carries the identity and the parts it was given, and only those', () => {
      const embedding = { createProvider: jest.fn(), getModels: () => [] }
      const icon = { svg: '<svg/>' }
      const plugin = defineProvider(spec({ icon, embedding }))
      expect(plugin.metadata.providerName).toBe('KIT')
      expect(plugin.config.requiresApiKey).toBe(true)
      expect(plugin.icon).toBe(icon)
      expect(plugin.embedding).toBe(embedding)
      expect(plugin.image).toBeUndefined()
      expect(plugin.dispose).toBeUndefined()
      expect(plugin.text?.capabilities).toEqual({ webSearch: false, toolUse: true })
      expect(plugin.text?.tools?.format).toBe('openai')
    })

    it('makes the text provider with the given factory, passing the base URL', () => {
      const factory = jest.fn(() => fakeProvider())
      const plugin = defineProvider(spec({}, factory))
      plugin.text?.createProvider('http://localhost:1234')
      expect(factory).toHaveBeenCalledWith('http://localhost:1234')
    })

    it('keeps the text members that are the provider’s own', () => {
      const schema = { groups: [] }
      const plugin = defineProvider(
        spec({
          text: {
            capabilities: { webSearch: true },
            attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' },
            getProviderOptionsSchema: () => schema,
            thinkingTurnRule: { optionKey: 'think', enabledValues: [true] },
            charsPerToken: 4,
            tools: { format: 'openai' },
          },
        }),
      )
      expect(plugin.text?.getProviderOptionsSchema?.()).toBe(schema)
      expect(plugin.text?.thinkingTurnRule).toEqual({ optionKey: 'think', enabledValues: [true] })
      expect(plugin.text?.charsPerToken).toBe(4)
    })
  })

  describe('validateApiKey', () => {
    it('asks the provider made for the base URL', async () => {
      const validate = jest.fn(async () => true)
      const factory = jest.fn(() => fakeProvider({ validateApiKey: validate }))
      await expect(defineProvider(spec({}, factory)).validateApiKey('k', 'http://x')).resolves.toBe(true)
      expect(factory).toHaveBeenCalledWith('http://x')
      expect(validate).toHaveBeenCalledWith('k')
    })

    it('answers false when the provider throws', async () => {
      const plugin = defineProvider(spec({}, () => fakeProvider({ validateApiKey: async () => Promise.reject(new Error('down')) })))
      await expect(plugin.validateApiKey('k')).resolves.toBe(false)
    })

    it('answers false when the provider cannot be made', async () => {
      const plugin = defineProvider(
        spec({}, () => {
          throw new Error('bad URL')
        }),
      )
      await expect(plugin.validateApiKey('k', 'nonsense')).resolves.toBe(false)
    })

    it('uses the check it is given instead', async () => {
      const own = jest.fn(async () => Promise.reject(new Error('a sentence for the profile editor')))
      const plugin = defineProvider(spec({ validateApiKey: own }))
      await expect(plugin.validateApiKey('k', 'http://x')).rejects.toThrow('a sentence for the profile editor')
      expect(own).toHaveBeenCalledWith('k', 'http://x')
    })
  })

  describe('text.getAvailableModels', () => {
    it('answers the provider’s list as it is, then the static IDs it lacks', async () => {
      const plugin = defineProvider(
        spec({ staticModelIds: ['live-b', 'static-c'] }, () =>
          fakeProvider({ getAvailableModels: async () => ['live-a', 'live-b', 'live-a'] }),
        ),
      )
      await expect(plugin.text?.getAvailableModels('k')).resolves.toEqual(['live-a', 'live-b', 'live-a', 'static-c'])
    })

    it('answers the static IDs when listing fails', async () => {
      const plugin = defineProvider(
        spec({ staticModelIds: ['static-a'] }, () => fakeProvider({ getAvailableModels: async () => Promise.reject(new Error('down')) })),
      )
      await expect(plugin.text?.getAvailableModels('k')).resolves.toEqual(['static-a'])
    })

    it('answers an empty list when listing fails and there are no static IDs', async () => {
      const plugin = defineProvider(spec({}, () => fakeProvider({ getAvailableModels: async () => Promise.reject(new Error('down')) })))
      await expect(plugin.text?.getAvailableModels('k', 'http://x')).resolves.toEqual([])
    })

    it('uses the list it is given instead', async () => {
      const own = jest.fn(async () => ['own'])
      const base = spec()
      const plugin = defineProvider({ ...base, text: { ...base.text, getAvailableModels: own } })
      await expect(plugin.text?.getAvailableModels('k', 'http://x')).resolves.toEqual(['own'])
      expect(own).toHaveBeenCalledWith('k', 'http://x')
    })
  })

  describe('text.tools', () => {
    it('derives all five hooks from the format', () => {
      const tools = defineProvider(spec()).text?.tools
      for (const hook of ['formatTools', 'parseToolCalls', 'hasTextToolMarkers', 'parseTextToolCalls', 'stripTextToolMarkers'] as const) {
        expect({ hook, type: typeof tools?.[hook] }).toEqual({ hook, type: 'function' })
      }
    })

    it('lets a given hook win over the derived one, and leaves the rest derived', () => {
      const parseToolCalls = jest.fn(() => [])
      const base = spec()
      const tools = defineProvider({ ...base, text: { ...base.text, tools: { format: 'openai', parseToolCalls } } }).text?.tools
      expect(tools?.parseToolCalls).toBe(parseToolCalls)
      expect(tools?.hasTextToolMarkers?.('<tool_call><name>x</name></tool_call>')).toBe(true)
    })

    it('reads only <tool_use> markup when told to', () => {
      const base = spec()
      const tools = defineProvider({ ...base, text: { ...base.text, tools: { format: 'google', textMarkers: 'tool-use' } } }).text?.tools
      expect(tools?.hasTextToolMarkers?.('<tool_call><name>x</name></tool_call>')).toBe(false)
      expect(tools?.hasTextToolMarkers?.('<tool_use><name>x</name></tool_use>')).toBe(true)
    })

    it('answers an empty list when a tool list cannot be read', () => {
      const tools = defineProvider(spec()).text?.tools
      expect(tools?.formatTools?.([null])).toEqual([])
    })
  })

  describe('the derived hooks match the hand-written ones of today’s providers', () => {
    /** A contract-0 provider as the host holds it. */
    function hostView(dir: string): ProviderPlugin {
      const { plugin } = require(path.join(REPO_ROOT, 'plugins/dist', dir, 'index.js')) as { plugin: unknown }
      return adaptFlatProviderPlugin(plugin)
    }

    it.each([
      ['qtap-plugin-anthropic', 'anthropic', 'xml'],
      ['qtap-plugin-google', 'google', 'tool-use'],
      ['qtap-plugin-deepseek', 'openai', 'xml'],
    ] as const)('%s (%s tools, %s markers)', (dir, format, textMarkers) => {
      const base = spec()
      const derived = defineProvider({ ...base, text: { ...base.text, tools: { format, textMarkers } } }).text?.tools
      expect(runToolHooks(derived)).toEqual(runToolHooks(hostView(dir).text?.tools))
    })
  })
})
