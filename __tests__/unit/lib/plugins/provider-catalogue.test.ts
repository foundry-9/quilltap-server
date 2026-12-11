/**
 * @jest-environment node
 *
 * The provider catalogue (`lib/plugins/provider-catalogue.ts`), read over the
 * seventeen bundled plugins' real builds: the capability filter, legacy names
 * resolved at lookup (and at one real call site, image provider creation),
 * `runsLocally`, and the attachment facts that replaced the host's hand-kept
 * `PROVIDER_ATTACHMENT_CAPABILITIES` table — held here to the values that
 * table gave, as a fixed expectation.
 */

import {
  getProviderFacts,
  listProviderFacts,
  listProviderNames,
  providerAttachmentMimeTypes,
  providerEmbeddingModels,
  providerRunsLocally,
  providerServes,
  imageTransportingProviderNames,
  isSameProvider,
  resolveProviderName,
} from '@/lib/plugins/provider-catalogue'
import {
  getImageGenerationModels,
  getImageProviderConstraints,
  providerRegistry,
} from '@/lib/plugins/provider-registry'
import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry'
import { isLocalProvider } from '@/lib/llm/local-providers'
import { attachmentMimeTypes, MIME_TYPE_CATEGORIES, profileAcceptsMimeType } from '@/lib/llm/attachment-support'
import { profileSupportsMimeType } from '@/lib/llm/connection-profile-utils'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { loadBundledProviderPlugins } from '../../../helpers/bundled-provider-plugins'
import { bundledLocalProviderNames, scanBundledLocalProviders } from '../../../helpers/bundled-local-providers'
import { setLocalProviders } from '@/lib/plugins/provider-locality'
import { pluginRegistry } from '@/lib/plugins/registry'

const { createImageProvider } = jest.requireActual<typeof import('@/lib/llm/plugin-factory')>('@/lib/llm/plugin-factory')

const bundled = loadBundledProviderPlugins()

beforeAll(async () => {
  await providerRegistry.initialize(bundled.providers)
  await searchProviderRegistry.initialize(bundled.searchProviders)
  // Which providers run locally is read from the scanned plugin manifests;
  // this file fills the registries without a scan, so it is told what the
  // bundled manifests declare.
  scanBundledLocalProviders()
})

afterAll(async () => {
  await providerRegistry.initialize([])
  await searchProviderRegistry.initialize([])
})

describe('the capability filter', () => {
  it('lists each kind from the plugins that serve it, in registry order', () => {
    const names = (capability: 'chat' | 'image' | 'embedding' | 'search') =>
      listProviderFacts({ capability }).map((facts) => facts.name)
    expect(names('chat')).toEqual(['LLAMA_CPP', 'OLLAMA', 'DEEPSEEK', 'NANOGPT', 'OPENAI_COMPATIBLE', 'Z_AI', 'ANTHROPIC', 'GOOGLE', 'GROK', 'OPENAI', 'OPENROUTER'])
    expect(names('image')).toEqual(['NANOGPT', 'Z_AI', 'GOOGLE', 'GROK', 'OPENAI', 'OPENROUTER'])
    expect(names('embedding')).toEqual(['BUILTIN', 'LLAMA_CPP', 'OLLAMA', 'NANOGPT', 'OPENAI', 'OPENROUTER'])
    expect(names('search')).toEqual(['BRAVE', 'SERPER'])
    for (const capability of ['chat', 'image', 'embedding', 'search'] as const) {
      expect(listProviderNames(capability)).toEqual(names(capability))
    }
  })

  it('lists everything without a filter: provider plugins, then search plugins', () => {
    expect(listProviderFacts().map((facts) => facts.name)).toEqual([
      'BUILTIN', 'LLAMA_CPP', 'OLLAMA', 'DEEPSEEK', 'NANOGPT', 'OPENAI_COMPATIBLE', 'Z_AI',
      'ANTHROPIC', 'GOOGLE', 'GROK', 'OPENAI', 'OPENROUTER', 'BRAVE', 'SERPER',
    ])
  })

  it('says which kinds a provider serves', () => {
    expect(getProviderFacts('NANOGPT')?.kinds).toEqual(['chat', 'image', 'embedding'])
    expect(getProviderFacts('BUILTIN')?.kinds).toEqual(['embedding'])
    expect(getProviderFacts('SERPER')?.kinds).toEqual(['search'])
    expect(providerServes('OLLAMA', 'embedding')).toBe(true)
    expect(providerServes('ANTHROPIC', 'embedding')).toBe(false)
    expect(providerServes('BRAVE', 'search')).toBe(true)
    expect(providerServes('VOYAGE', 'embedding')).toBe(false)
    expect(getProviderFacts('VOYAGE')).toBeNull()
  })

  it('reads the registry at call time, so a plugin change shows at once', async () => {
    await providerRegistry.initialize(bundled.providers.filter((p) => p.metadata.providerName !== 'OLLAMA'))
    try {
      expect(providerServes('OLLAMA', 'embedding')).toBe(false)
      expect(listProviderNames('embedding')).not.toContain('OLLAMA')
    } finally {
      await providerRegistry.initialize(bundled.providers)
    }
    expect(providerServes('OLLAMA', 'embedding')).toBe(true)
  })
})

describe('legacy names', () => {
  it('resolve to the plugin that lists them, ignoring case, without renaming the row', () => {
    const facts = getProviderFacts('GOOGLE_IMAGEN')
    expect(facts?.name).toBe('GOOGLE')
    expect(facts?.legacyNames).toEqual(['GOOGLE_IMAGEN'])
    expect(getProviderFacts('google_imagen')?.name).toBe('GOOGLE')
    expect(providerServes('GOOGLE_IMAGEN', 'image')).toBe(true)
    expect(resolveProviderName('GOOGLE_IMAGEN')).toBe('GOOGLE')
    expect(resolveProviderName('GOOGLE')).toBe('GOOGLE')
    expect(resolveProviderName('NOT_A_PROVIDER')).toBe('NOT_A_PROVIDER')
  })

  it('treats a legacy name and the name it resolves to as one provider', () => {
    expect(isSameProvider('GOOGLE', 'GOOGLE')).toBe(true)
    expect(isSameProvider('GOOGLE_IMAGEN', 'GOOGLE')).toBe(true)
    expect(isSameProvider('GOOGLE', 'GOOGLE_IMAGEN')).toBe(true)
    expect(isSameProvider('google', 'GOOGLE')).toBe(true)
    expect(isSameProvider('GOOGLE_IMAGEN', 'OPENAI')).toBe(false)
    expect(isSameProvider('NOT_A_PROVIDER', 'NOT_A_PROVIDER')).toBe(true)
    expect(isSameProvider('NOT_A_PROVIDER', 'GOOGLE')).toBe(false)
  })

  it('are not listed as providers of their own', () => {
    expect(listProviderFacts().map((facts) => facts.name)).not.toContain('GOOGLE_IMAGEN')
    expect(listProviderNames('image')).not.toContain('GOOGLE_IMAGEN')
  })

  it('reach the Google plugin when an image provider is created for a GOOGLE_IMAGEN row', () => {
    const fromLegacy = createImageProvider('GOOGLE_IMAGEN')
    const fromCurrent = createImageProvider('GOOGLE')
    expect(fromLegacy.constructor).toBe(fromCurrent.constructor)
    expect(fromLegacy.supportedModels).toEqual(fromCurrent.supportedModels)
  })

  it('leave the registry\'s own lookup exact, so a GOOGLE_IMAGEN row reads image facts as it did before', () => {
    // Resolving in `getProvider` would hand such a row Google's per-model
    // orientation support, which it has never had: a change for the owner to
    // choose, not part of this neutral phase.
    expect(providerRegistry.getProvider('GOOGLE_IMAGEN')).toBeNull()
    expect(getImageGenerationModels('GOOGLE_IMAGEN')).toBeNull()
    // The spec's traced item ("no constraints or LoRA support") cannot be
    // reproduced: the Google plugin declares neither, under either name.
    expect(getImageProviderConstraints('GOOGLE')).toBeNull()
    expect(getImageProviderConstraints('GOOGLE_IMAGEN')).toBeNull()
  })
})

describe('runsLocally', () => {
  it('is true for Ollama and llama.cpp, ignoring case, and false for the rest', () => {
    const local = listProviderFacts().filter((facts) => facts.runsLocally).map((facts) => facts.name)
    expect(local).toEqual(['LLAMA_CPP', 'OLLAMA'])
    expect(providerRunsLocally('llama_cpp')).toBe(true)
    expect(providerRunsLocally('OPENAI_COMPATIBLE')).toBe(false)
    expect(providerRunsLocally(null)).toBe(false)
    expect(providerRunsLocally('')).toBe(false)
  })

  it('is what isLocalProvider answers', () => {
    for (const facts of listProviderFacts()) {
      expect(isLocalProvider(facts.name)).toBe(facts.runsLocally)
    }
  })

  it('comes from the scanned manifests, not from which provider plugins are loaded', async () => {
    // Nothing scanned: nothing is local, Ollama included.
    setLocalProviders([])
    expect(providerRunsLocally('OLLAMA')).toBe(false)
    expect(providerRunsLocally('LLAMA_CPP')).toBe(false)

    // Scanned and declared: local whether or not the plugin's code is in the
    // provider registry (switched off, or failed to load).
    await providerRegistry.initialize([])
    try {
      await pluginRegistry.initialize({ plugins: [], errors: [], localProviderNames: bundledLocalProviderNames() })
      expect(providerRunsLocally('OLLAMA')).toBe(true)
      expect(providerRunsLocally('llama_cpp')).toBe(true)
      expect(providerRunsLocally('OPENAI')).toBe(false)
    } finally {
      await providerRegistry.initialize(bundled.providers)
      pluginRegistry.reset()
      scanBundledLocalProviders()
    }
  })
})

/**
 * What the deleted host table `PROVIDER_ATTACHMENT_CAPABILITIES`
 * (`lib/llm/attachment-support.ts`) gave each provider, written down before
 * the table went. Every bundled plugin's own declaration must give the same.
 */
const ATTACHMENT_TYPES_BEFORE_THE_CATALOGUE: Record<string, string[]> = {
  OPENAI: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  ANTHROPIC: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'text/plain'],
  GOOGLE: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  GROK: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  OLLAMA: [],
  LLAMA_CPP: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  OPENROUTER: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  OPENAI_COMPATIBLE: [],
  NANOGPT: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  DEEPSEEK: [],
  Z_AI: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
}

describe('attachment support, from the plugins', () => {
  it('reads all seventeen bundled plugins', () => {
    expect(bundled.directories).toHaveLength(17)
  })

  it.each(Object.entries(ATTACHMENT_TYPES_BEFORE_THE_CATALOGUE))(
    '%s gives the MIME types the host table gave',
    (provider, types) => {
      expect(providerAttachmentMimeTypes(provider)).toEqual(types)
      expect(getProviderFacts(provider)?.attachmentSupport?.supportsAttachments).toBe(types.length > 0)
    },
  )

  it('covers every bundled chat provider, and gives the others nothing', () => {
    const chat = listProviderNames('chat')
    expect([...chat].sort()).toEqual(Object.keys(ATTACHMENT_TYPES_BEFORE_THE_CATALOGUE).sort())
    for (const facts of listProviderFacts()) {
      if (!facts.kinds.includes('chat')) {
        expect(facts.attachmentSupport).toBeNull()
        expect(providerAttachmentMimeTypes(facts.name)).toEqual([])
      }
    }
  })

  it('names the providers whose plugins send images', () => {
    expect(imageTransportingProviderNames()).toEqual([
      'llama.cpp', 'NanoGPT', 'Z.AI (GLM)', 'Anthropic', 'Google Gemini', 'Grok (xAI)', 'OpenAI', 'OpenRouter',
    ])
  })

  it('gives the browser, from the providers payload, the answers the server gives from the catalogue', () => {
    const mimeTypes = [...MIME_TYPE_CATEGORIES.images, ...MIME_TYPE_CATEGORIES.documents, ...MIME_TYPE_CATEGORIES.text]
    for (const facts of listProviderFacts({ capability: 'chat' })) {
      // What the browser holds: the facts as JSON, as GET /api/v1/providers sends them.
      const payload = JSON.parse(JSON.stringify(facts)) as typeof facts
      for (const supportsImageUpload of [true, false]) {
        const profile = { provider: facts.name, supportsImageUpload } as ConnectionProfile
        for (const mimeType of mimeTypes) {
          expect({ provider: facts.name, supportsImageUpload, mimeType, accepts: profileAcceptsMimeType(profile, mimeType, attachmentMimeTypes(payload.attachmentSupport)) })
            .toEqual({ provider: facts.name, supportsImageUpload, mimeType, accepts: profileSupportsMimeType(profile, mimeType) })
        }
      }
    }
  })

  it('gives an unknown provider no MIME types', () => {
    expect(providerAttachmentMimeTypes('NOT_A_PROVIDER')).toEqual([])
  })
})

describe('models', () => {
  it('lists each image provider\'s declared models, or its own list when it declares none', () => {
    expect(getProviderFacts('OPENAI')?.imageModels.map((m) => m.id)).toContain('dall-e-3')
    expect(getProviderFacts('GROK')?.imageModels.length).toBeGreaterThan(0)
    expect(getProviderFacts('ANTHROPIC')?.imageModels).toEqual([])
  })

  it('lists each embedding provider\'s declared models', () => {
    expect(getProviderFacts('OPENAI')?.embeddingModels.length).toBeGreaterThan(0)
    expect(providerEmbeddingModels('OPENAI')).toEqual(getProviderFacts('OPENAI')?.embeddingModels)
    expect(providerEmbeddingModels('ANTHROPIC')).toEqual([])
    expect(providerEmbeddingModels('NOT_A_PROVIDER')).toBeNull()
  })
})
