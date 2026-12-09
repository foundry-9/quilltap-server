/**
 * @jest-environment node
 */

/**
 * The legacy plugin contract, for the transition (refactor-4-17-plugin-contract.md
 * §5.7, §7 Phase 5).
 *
 * - A contract-0 flat provider adapts to contract 1's `ProviderPlugin` as the
 *   host read it before: a part where the old capability flag was set, the
 *   tool hooks and text capabilities moved into `text`, `colors` and
 *   `defaultBaseUrl` dropped, methods still called on the plugin, and the same
 *   view for the same plugin. Every bundled provider derives the capabilities
 *   it declared.
 * - A manifest with a `contract` stamp bypasses the legacy path. One without,
 *   from a bundled plugin (`'included'`), goes through the frozen schema and
 *   its `compatibility` range, and the host holds its contract-1 form; from an
 *   npm or linked plugin it is refused with `assessContract`'s
 *   `CONTRACT_MISSING` message (S1.P8).
 * - Only the plugin scan, the loader and the installer import
 *   `legacy-contract.ts`.
 */

import path from 'node:path'
import ts from 'typescript'
import { stampManifest, type ProviderPlugin } from '@quilltap/plugin-sdk'
import { adaptFlatProviderPlugin, adaptLegacyManifest, isLegacyManifestData, validatePluginManifest } from '@/lib/plugins/legacy-contract'
import { readManifestData } from '@/lib/plugins/manifest-loader'
import { deriveProviderCapabilities } from '@/lib/plugins/provider-registry'
import { readSourceFiles, REPO_ROOT } from '../../../helpers/source-tree'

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

/** A contract-0 flat provider that records which object its methods ran on. */
function flatProvider(capabilities: Record<string, boolean | undefined>) {
  const flat = {
    metadata: {
      providerName: 'FLAT',
      displayName: 'Flat',
      description: 'A contract-0 provider',
      abbreviation: 'FLT',
      colors: { bg: 'bg-x', text: 'text-x', icon: 'text-x' },
    },
    config: { requiresApiKey: true, requiresBaseUrl: false, defaultBaseUrl: 'https://old.example.com' },
    capabilities,
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' },
    icon: { svg: '<svg/>' },
    toolFormat: 'anthropic' as const,
    charsPerToken: 4,
    calls: [] as unknown[],
    createProvider(this: unknown) {
      flat.calls.push(this)
      return { kind: 'text' }
    },
    getAvailableModels: async () => ['m-1'],
    validateApiKey: async () => true,
    formatTools(this: unknown, tools: unknown) {
      flat.calls.push(this)
      return tools
    },
    createImageProvider: () => ({ kind: 'image' }),
    getImageGenerationModels: () => [{ id: 'img-1', name: 'Image one' }],
    createEmbeddingProvider: () => ({ kind: 'embedding' }),
    getEmbeddingModels: () => [{ id: 'emb-1', name: 'Embedding one' }],
  }
  return flat
}

describe('adaptFlatProviderPlugin', () => {
  it('maps a chat provider onto the text part', () => {
    const flat = flatProvider({ chat: true, imageGeneration: false, embeddings: false, webSearch: true, toolUse: true })
    const view = adaptFlatProviderPlugin(flat)

    expect(view.metadata).toEqual({ providerName: 'FLAT', displayName: 'Flat', description: 'A contract-0 provider', abbreviation: 'FLT' })
    expect(view.config).toEqual({ requiresApiKey: true, requiresBaseUrl: false })
    expect(view.icon).toEqual({ svg: '<svg/>' })
    expect(view.text?.capabilities).toEqual({ webSearch: true, toolUse: true })
    expect(view.text?.charsPerToken).toBe(4)
    expect(view.text?.tools?.format).toBe('anthropic')
    expect(view.image).toBeUndefined()
    expect(view.embedding).toBeUndefined()
    expect(deriveProviderCapabilities(view)).toEqual({
      chat: true,
      imageGeneration: false,
      embeddings: false,
      webSearch: true,
      toolUse: true,
    })
  })

  it('keeps every method bound to the plugin', () => {
    const flat = flatProvider({ chat: true, imageGeneration: false, embeddings: false, webSearch: false })
    const view = adaptFlatProviderPlugin(flat)
    const { createProvider } = view.text!
    const formatTools = view.text!.tools!.formatTools!

    createProvider()
    formatTools([])
    expect(flat.calls).toEqual([flat, flat])
  })

  it('adds image and embedding parts where the flags say', () => {
    const flat = flatProvider({ chat: true, imageGeneration: true, embeddings: true, webSearch: false })
    const view = adaptFlatProviderPlugin(flat)

    expect(view.image?.createProvider()).toEqual({ kind: 'image' })
    expect(view.image?.getModels?.()).toEqual([{ id: 'img-1', name: 'Image one' }])
    expect(view.embedding?.createProvider()).toEqual({ kind: 'embedding' })
    expect(view.embedding?.getModels?.()).toEqual([{ id: 'emb-1', name: 'Embedding one' }])
  })

  it('gives an embedding-only plugin no text part, whatever factories it carries', () => {
    const view = adaptFlatProviderPlugin(flatProvider({ chat: false, imageGeneration: false, embeddings: true, webSearch: false }))
    expect(view.text).toBeUndefined()
    expect(view.image).toBeUndefined()
    expect(deriveProviderCapabilities(view)).toEqual({ chat: false, imageGeneration: false, embeddings: true, webSearch: false })
  })

  it('a flag without its factory throws the error the host threw before', () => {
    const flat = flatProvider({ chat: true, imageGeneration: true, embeddings: false, webSearch: false })
    const { createImageProvider: _gone, ...withoutFactory } = flat
    const view = adaptFlatProviderPlugin(withoutFactory)
    expect(() => view.image?.createProvider()).toThrow("Provider 'FLAT' does not implement createImageProvider")
  })

  it('gives the same view for the same plugin', () => {
    const flat = flatProvider({ chat: true, imageGeneration: false, embeddings: false, webSearch: false })
    expect(adaptFlatProviderPlugin(flat)).toBe(adaptFlatProviderPlugin(flat))
  })

  it('every bundled provider derives the capabilities it declared', () => {
    const manifests = readSourceFiles({ roots: ['plugins/dist'], extensions: ['/manifest.json'] })
    const checked: string[] = []
    for (const { rel, text } of manifests) {
      const dir = path.basename(path.dirname(rel))
      if (!dir.startsWith('qtap-plugin-')) continue
      const manifest = JSON.parse(text) as {
        capabilities: string[]
        contract?: number
        providerConfig?: { capabilities?: Record<string, unknown> }
      }
      if (!manifest.capabilities.some((c) => c === 'LLM_PROVIDER' || c === 'EMBEDDING_PROVIDER')) continue
      const bundle = require(path.join(REPO_ROOT, path.dirname(rel), 'index.js')) as { plugin?: { capabilities: Record<string, unknown> } }
      if (manifest.contract !== undefined) {
        // A plugin moved to contract 1 (spec 2 Phase 6 on) is not adapted: its
        // parts must give what its manifest declares. The manifest states the
        // four kinds only; `toolUse` and `samplingParameters` live on the text
        // part and are not part of the comparison.
        const { chat, imageGeneration, embeddings, webSearch } = deriveProviderCapabilities(
          bundle.plugin as unknown as ProviderPlugin,
        )
        expect({ dir, capabilities: { chat, imageGeneration, embeddings, webSearch } }).toEqual({
          dir,
          capabilities: manifest.providerConfig?.capabilities,
        })
      } else {
        const flat = bundle.plugin!
        expect({ dir, capabilities: deriveProviderCapabilities(adaptFlatProviderPlugin(flat)) }).toEqual({ dir, capabilities: flat.capabilities })
      }
      checked.push(dir)
    }
    expect(checked.length).toBeGreaterThanOrEqual(12)
  })
})

describe('which contract a manifest is read under', () => {
  const legacy = {
    name: 'qtap-plugin-old',
    title: 'Old',
    description: 'A contract-0 plugin',
    version: '1.0.0',
    author: 'Someone',
    compatibility: { quilltapVersion: '>=1.0.0' },
    capabilities: ['LLM_PROVIDER', 'THEME'],
    typescript: true,
    frontend: 'NONE',
    providerConfig: {
      providerName: 'OLD',
      displayName: 'Old',
      description: 'Old provider',
      abbreviation: 'OLD',
      colors: { bg: 'bg-x', text: 'text-x', icon: 'text-x' },
    },
  }

  it('an unstamped bundled manifest goes through the frozen schema and is held in its contract-1 form', () => {
    expect(isLegacyManifestData(legacy)).toBe(true)
    const read = readManifestData(legacy, 'included')

    expect(read.success).toBe(true)
    if (!read.success) return
    expect(read.capabilities).toEqual(['LLM_PROVIDER', 'THEME'])
    expect(read.manifest.capabilities).toEqual(['LLM_PROVIDER'])
    expect(read.manifest.contract).toBeUndefined()
    expect(read.manifest).not.toHaveProperty('compatibility')
    expect(read.manifest).not.toHaveProperty('typescript')
    expect(read.manifest.providerConfig).not.toHaveProperty('colors')
    expect(read.manifest.providerConfig?.providerName).toBe('OLD')
  })

  it.each(['npm', 'linked'] as const)('an unstamped manifest from a %s plugin is refused with the rebuild message', (source) => {
    const read = readManifestData(legacy, source)
    expect(read).toEqual({
      success: false,
      error: 'qtap-plugin-old was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).',
      details: { code: 'CONTRACT_MISSING' },
    })
  })

  it('an unstamped bundled manifest outside its compatibility range is refused', () => {
    const read = readManifestData({ ...legacy, compatibility: { quilltapVersion: '>=999.0.0' } }, 'included')
    expect(read).toMatchObject({ success: false })
    expect(!read.success && read.error).toMatch(/^Incompatible with Quilltap .+\. Requires: >=999\.0\.0$/)
  })

  it('a stamped manifest bypasses the legacy path', () => {
    const { compatibility: _c, typescript: _t, frontend: _f, ...rest } = legacy
    const stamped = stampManifest({
      ...rest,
      capabilities: ['LLM_PROVIDER'],
      providerConfig: { providerName: 'NEW', displayName: 'New', description: 'New provider', abbreviation: 'NEW' },
    })
    expect(isLegacyManifestData(stamped)).toBe(false)

    const read = readManifestData(stamped, 'npm')
    expect(read).toMatchObject({ success: true, capabilities: ['LLM_PROVIDER'] })
    if (read.success) expect(read.manifest.contract).toBe(1)

    // The contract schema, not the frozen one, judges it: a contract-0 field is refused.
    expect(readManifestData({ ...stamped, compatibility: { quilltapVersion: '>=1.0.0' } }, 'npm').success).toBe(false)
  })

  it('a manifest built for another contract is refused with its message', () => {
    const read = readManifestData({ ...stampManifest({ name: 'qtap-plugin-next', title: 'N', description: 'n', version: '1.0.0', author: 'A' }), contract: 2 }, 'npm')
    expect(read).toMatchObject({ success: false })
    expect(!read.success && read.error).toMatch(/built for plugin contract 2; this Quilltap loads contract 1/)
  })

  it('adaptLegacyManifest keeps every field contract 1 kept', () => {
    const parsed = validatePluginManifest({ ...legacy, keywords: ['k'], permissions: { network: ['x.example'] }, enabledByDefault: true })
    const held = adaptLegacyManifest(parsed)
    expect(held).toMatchObject({
      name: 'qtap-plugin-old',
      keywords: ['k'],
      enabledByDefault: true,
      permissions: { network: ['x.example'] },
    })
  })
})

describe('the legacy contract chokepoint', () => {
  const ALLOWED = [
    'lib/plugins/installer.ts',
    'lib/plugins/loader.ts',
    'lib/plugins/manifest-loader.ts',
  ]

  it('only the scan, the loader and the installer import it', () => {
    const importers = readSourceFiles({
      roots: ['lib', 'app', 'components', 'hooks', 'instrumentation.ts', 'server.ts', 'proxy.ts', 'packages', 'plugins'],
    })
      .filter(({ text }) =>
        ts.preProcessFile(text, true, true).importedFiles.some(({ fileName }) => /(^|\/)legacy-contract$/.test(fileName)),
      )
      .map(({ rel }) => rel)
      .sort()
    expect(importers).toEqual(ALLOWED)
  })
})
