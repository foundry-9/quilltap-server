/**
 * @jest-environment node
 *
 * A provider's tool hooks give the same answers after the move onto
 * `defineProvider` as its hand-written ones did
 * (refactor-4-17-first-party-plugins.md §5.6, §7 Phase 8).
 *
 * Each provider's five hooks (`formatTools`, `parseToolCalls`,
 * `hasTextToolMarkers`, `parseTextToolCalls`, `stripTextToolMarkers`) were run
 * over the fixed cases in `__tests__/helpers/tool-hook-cases.ts` before the
 * hooks were deleted, and the outputs recorded in
 * `__tests__/fixtures/plugins/tool-hooks/<plugin>.json`. The plugin the host
 * loads today must give the same outputs (a contract-0 plugin is read through
 * the host's legacy adapter, as the loader reads it), and so must the hooks
 * `defineProvider` derives from the provider's tool format and text markers
 * alone.
 */

import fs from 'node:fs'
import path from 'node:path'
import type { ProviderPlugin } from '@quilltap/plugin-sdk'
import { defineProvider, type ProviderToolsSpec } from '@quilltap/plugin-sdk/runtime'
import { adaptFlatProviderPlugin } from '@/lib/plugins/legacy-contract'
import { REPO_ROOT } from '../../helpers/source-tree'
import { runToolHooks, type ToolHookOutputs } from '../../helpers/tool-hook-cases'

/**
 * The providers whose hand-written hooks were recorded, by phase, with the
 * tool format and text markers that say what `defineProvider` derives.
 */
const RECORDED: Readonly<Record<string, Pick<ProviderToolsSpec, 'format' | 'textMarkers'>>> = {
  // Phase 8 (batch C)
  'qtap-plugin-llamacpp': { format: 'openai', textMarkers: 'xml' },
  'qtap-plugin-ollama': { format: 'openai', textMarkers: 'xml' },
  // Phase 9 (batch D)
  'qtap-plugin-deepseek': { format: 'openai', textMarkers: 'xml' },
  'qtap-plugin-nanogpt': { format: 'openai', textMarkers: 'xml' },
  'qtap-plugin-openai-compatible': { format: 'openai', textMarkers: 'xml' },
  'qtap-plugin-z-ai': { format: 'openai', textMarkers: 'xml' },
  // Phase 10 (batch E)
  'qtap-plugin-anthropic': { format: 'anthropic', textMarkers: 'xml' },
  'qtap-plugin-google': { format: 'google', textMarkers: 'tool-use' },
  'qtap-plugin-grok': { format: 'openai', textMarkers: 'xml' },
  'qtap-plugin-openai': { format: 'openai', textMarkers: 'xml' },
  'qtap-plugin-openrouter': { format: 'openai', textMarkers: 'xml' },
}

function recorded(dir: string): ToolHookOutputs {
  const file = path.join(REPO_ROOT, '__tests__/fixtures/plugins/tool-hooks', `${dir}.json`)
  return JSON.parse(fs.readFileSync(file, 'utf-8')) as ToolHookOutputs
}

/** The provider as the host holds it: a stamped plugin as it is, an unstamped one adapted. */
function hostView(dir: string): ProviderPlugin {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins/dist', dir, 'manifest.json'), 'utf-8')) as {
    contract?: number
  }
  const { plugin } = require(path.join(REPO_ROOT, 'plugins/dist', dir, 'index.js')) as { plugin: unknown }
  return manifest.contract !== undefined ? (plugin as ProviderPlugin) : adaptFlatProviderPlugin(plugin)
}

/** The hooks `defineProvider` derives for a tool format and text markup, and nothing else. */
function derivedHooks(tools: Pick<ProviderToolsSpec, 'format' | 'textMarkers'>) {
  return defineProvider({
    pluginName: 'qtap-plugin-parity',
    metadata: { providerName: 'PARITY', displayName: 'Parity', description: 'Derived hooks only', abbreviation: 'PAR' },
    config: { requiresApiKey: false, requiresBaseUrl: false },
    provider: () => {
      throw new Error('not called')
    },
    text: {
      capabilities: { webSearch: false },
      attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' },
      tools: { ...tools },
    },
  }).text?.tools
}

describe.each(Object.keys(RECORDED).map((dir) => [dir]))('%s tool hooks', (dir) => {
  it('give the recorded outputs on every case', () => {
    expect(runToolHooks(hostView(dir).text?.tools)).toEqual(recorded(dir))
  })

  it('are what defineProvider derives from the format and text markers', () => {
    expect(runToolHooks(derivedHooks(RECORDED[dir]))).toEqual(recorded(dir))
  })
})
