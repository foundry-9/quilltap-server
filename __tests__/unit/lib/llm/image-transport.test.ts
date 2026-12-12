/**
 * @jest-environment node
 *
 * `providerCanTransportImages` reads the plugin's own attachment declaration
 * through the provider catalogue (the live plugin registry). Bug 91 made that
 * predicate load-bearing — it gates the describe-fallback, the
 * image-description-profile guard, and the describer auto-pick — and bug 97
 * was what happens when two copies of the declaration disagree: OpenRouter's
 * plugin still declared the pre-vision `supportsAttachments: false` long
 * after its provider learned to serialise `image_url` parts. The host's static
 * mirror of the declarations is gone (refactor 4.17, the provider catalogue);
 * `__tests__/unit/lib/plugins/provider-catalogue.test.ts` holds every bundled
 * plugin's built declaration to the values the mirror gave.
 *
 * So this file does two things:
 *   1. exercises the registry branch with fixed and with the **real, built**
 *      plugin declarations, and
 *   2. holds each plugin's `manifest.json` against its own build (bug 118).
 *
 * On (2): the build stays authoritative — a manifest/build disagreement is a
 * *manifest* bug, and that is the direction the assertions read. But leaving
 * the manifest out of the comparison entirely, as this file originally did,
 * made it the one copy of the declaration with nothing gating it, and so the
 * only copy free to rot. NanoGPT's said `supported: false` for eleven plugin
 * versions after bug 91 taught it to forward images.
 *
 * The node environment is deliberate: the plugin bundles are Node artefacts.
 */

import fs from 'fs'
import path from 'path'

import { providerCanTransportImages } from '@/lib/llm/image-transport'
import { getAttachmentSupport } from '@/lib/plugins/provider-registry'
import type { AttachmentSupport } from '@quilltap/plugin-sdk'

jest.mock('@/lib/plugins/provider-registry', () => ({
  getAttachmentSupport: jest.fn(),
}))

const mockGetAttachmentSupport = jest.mocked(getAttachmentSupport)

/** Stand the registry up with a fixed set of plugin declarations. */
function registryUp(declarations: Record<string, AttachmentSupport>): void {
  mockGetAttachmentSupport.mockImplementation(
    name => declarations[name.toUpperCase()] ?? null
  )
}

// ---- The real, built plugin declarations --------------------------------

const PLUGIN_DIST = path.join(process.cwd(), 'plugins', 'dist')

/**
 * Load every bundled provider plugin's `attachmentSupport` from its built
 * `index.js` — the very object `provider-registry` hands to the predicate in
 * production. Reading the build (not the source, and not `manifest.json`)
 * matters: bug 97's `manifest.json` was already correct, and it was the
 * compiled declaration that was wrong.
 */
function loadBuiltPluginDeclarations(): Record<string, AttachmentSupport> {
  const declarations: Record<string, AttachmentSupport> = {}
  for (const dir of fs.readdirSync(PLUGIN_DIST)) {
    const entry = path.join(PLUGIN_DIST, dir, 'index.js')
    if (!fs.existsSync(entry)) continue
    const loaded = jest.requireActual(entry) as Record<string, unknown>
    const plugin = ((loaded as { default?: unknown }).default ?? loaded) as {
      metadata?: { providerName?: string }
      attachmentSupport?: AttachmentSupport
      text?: { attachmentSupport?: AttachmentSupport }
    }
    const name = plugin.metadata?.providerName
    // A contract-1 plugin declares it on its text part; a contract-0 one at the top.
    const attachmentSupport = plugin.text?.attachmentSupport ?? plugin.attachmentSupport
    if (!name || !attachmentSupport) continue
    declarations[name.toUpperCase()] = attachmentSupport
  }
  return declarations
}

/** A plugin manifest's `providerConfig.attachmentSupport`, as authored. */
interface ManifestAttachmentSupport {
  supported: boolean
  mimeTypes: string[]
  description?: string
}

/**
 * Load every bundled provider plugin's *manifest* declaration of the same
 * capability. Nothing in `app/` or `lib/` reads this field, which is exactly
 * why it needs a test: a declaration with no reader produces no symptom when
 * it goes stale (bug 118). Keyed by `providerConfig.providerName` so it lines
 * up with the built declarations above.
 */
function loadManifestDeclarations(): Record<string, ManifestAttachmentSupport> {
  const declarations: Record<string, ManifestAttachmentSupport> = {}
  for (const dir of fs.readdirSync(PLUGIN_DIST)) {
    const manifestPath = path.join(PLUGIN_DIST, dir, 'manifest.json')
    if (!fs.existsSync(manifestPath)) continue
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
      providerConfig?: {
        providerName?: string
        attachmentSupport?: ManifestAttachmentSupport
      }
    }
    const name = manifest.providerConfig?.providerName
    const support = manifest.providerConfig?.attachmentSupport
    if (!name || !support) continue
    declarations[name.toUpperCase()] = support
  }
  return declarations
}

describe('providerCanTransportImages', () => {
  afterEach(() => {
    jest.clearAllMocks()
  })

  describe('with the registry initialised (the production branch)', () => {
    it('trusts a plugin that declares image MIME types', () => {
      registryUp({
        OPENROUTER: {
          supportsAttachments: true,
          supportedMimeTypes: ['image/jpeg', 'image/png'],
        } as AttachmentSupport,
      })
      expect(providerCanTransportImages('OPENROUTER')).toBe(true)
      expect(providerCanTransportImages('openrouter')).toBe(true)
    })

    it('refuses a plugin that declares no attachment support', () => {
      registryUp({
        OLLAMA: {
          supportsAttachments: false,
          supportedMimeTypes: [],
        } as unknown as AttachmentSupport,
      })
      expect(providerCanTransportImages('OLLAMA')).toBe(false)
    })

    it('refuses a plugin that takes attachments but no images', () => {
      registryUp({
        PAPERONLY: {
          supportsAttachments: true,
          supportedMimeTypes: ['application/pdf', 'text/plain'],
        } as AttachmentSupport,
      })
      expect(providerCanTransportImages('PAPERONLY')).toBe(false)
    })

    it('assumes a provider no plugin declares for can send images', () => {
      registryUp({})
      // Nothing knows this one; we assume capability rather than cripple it.
      expect(providerCanTransportImages('SOME_THIRD_PARTY')).toBe(true)
    })
  })

  describe('with the real, built plugin declarations', () => {
    const declarations = loadBuiltPluginDeclarations()

    it('found the built plugins', () => {
      expect(Object.keys(declarations)).toContain('OPENROUTER')
      expect(Object.keys(declarations).length).toBeGreaterThan(5)
    })

    it('OpenRouter transports images — the bug 97 case, read the way production reads it', () => {
      registryUp(declarations)
      expect(declarations.OPENROUTER.supportsAttachments).toBe(true)
      expect(declarations.OPENROUTER.supportedMimeTypes).toEqual([
        'image/jpeg',
        'image/png',
        'image/gif',
        'image/webp',
      ])
      expect(providerCanTransportImages('OPENROUTER')).toBe(true)
    })

    it.each(['OLLAMA', 'DEEPSEEK', 'OPENAI_COMPATIBLE'])('%s does not transport images', (name) => {
      registryUp(declarations)
      expect(providerCanTransportImages(name)).toBe(false)
    })
  })

  /**
   * Bug 118's regression guard: the third copy of the same declaration. The
   * build wins on disagreement — the manifest is the copy that must be
   * corrected — but the disagreement has to fail here rather than wait for
   * someone to notice it a year later while chasing something else.
   */
  describe('plugin manifests agree with their own builds', () => {
    const built = loadBuiltPluginDeclarations()
    const manifests = loadManifestDeclarations()
    const shared = Object.keys(built)
      .filter(name => name in manifests)
      .sort()

    it('found the manifests to compare', () => {
      // Without this the whole block passes vacuously if the plugin layout
      // moves — which is the failure mode that let bug 118 sit unnoticed.
      expect(shared).toContain('NANOGPT')
      expect(shared).toContain('OPENROUTER')
      expect(shared.length).toBeGreaterThan(5)
    })

    it.each(shared)('%s manifest and build agree on whether attachments are supported', name => {
      expect({ provider: name, supported: manifests[name].supported }).toEqual({
        provider: name,
        supported: built[name].supportsAttachments === true,
      })
    })

    it.each(shared)('%s manifest and build declare the same image MIME types', name => {
      const manifestImages = (manifests[name].mimeTypes ?? [])
        .filter(t => t.startsWith('image/'))
        .sort()
      const builtImages = (built[name].supportedMimeTypes ?? [])
        .filter(t => t.startsWith('image/'))
        .sort()
      expect(manifestImages).toEqual(builtImages)
    })

    it('NanoGPT forwards images in all three declarations — the bug 118 case', () => {
      expect(manifests.NANOGPT.supported).toBe(true)
      expect(manifests.NANOGPT.mimeTypes.slice().sort()).toEqual([
        'image/gif',
        'image/jpeg',
        'image/png',
        'image/webp',
      ])
      expect(built.NANOGPT.supportsAttachments).toBe(true)
    })
  })
})
