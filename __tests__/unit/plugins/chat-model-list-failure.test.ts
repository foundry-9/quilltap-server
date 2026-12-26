/**
 * A chat provider that cannot fetch its model list says so (#1086).
 *
 * The provider door saves a chat list as the whole of what the provider
 * offers and removes the saved models it does not name; only an empty list or
 * a throw removes nothing. So a built-in list answered in place of a failed
 * fetch would delete good rows. Every bundled chat provider is asked here
 * through `text.createProvider`, as the door asks it. `fetch` is replaced;
 * nothing reaches the network.
 */

import fs from 'node:fs'
import path from 'node:path'

import type { ProviderPlugin } from '@quilltap/plugin-sdk'
import { STATIC_CHAT_MODEL_IDS } from '@/plugins/dist/qtap-plugin-z-ai/models'
import { ZAIProvider } from '@/plugins/dist/qtap-plugin-z-ai/provider'
import { REPO_ROOT } from '../../helpers/source-tree'

// The real clients over the fake `fetch`; Jest maps both names to mocks.
jest.mock('openai', () => jest.requireActual('../../../node_modules/openai/index.js'))
jest.mock('@anthropic-ai/sdk', () => jest.requireActual('../../../node_modules/@anthropic-ai/sdk/index.js'))

const PLUGINS = path.join(REPO_ROOT, 'plugins/dist')
const BASE_URL = 'http://attic.example:11434'

/** Bundled plugins that declare `LLM_PROVIDER`, read from their manifests. */
const CHAT_PLUGINS = fs
  .readdirSync(PLUGINS)
  .filter((dir) => fs.existsSync(path.join(PLUGINS, dir, 'manifest.json')))
  .filter((dir) =>
    JSON.parse(fs.readFileSync(path.join(PLUGINS, dir, 'manifest.json'), 'utf-8')).capabilities.includes('LLM_PROVIDER'),
  )

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let fetchSpy: jest.Mock
let originalFetch: typeof fetch

beforeEach(() => {
  originalFetch = global.fetch
  fetchSpy = jest.fn()
  global.fetch = fetchSpy as unknown as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
})

function loadPlugin(dir: string): ProviderPlugin {
  // The source, not the committed bundle beside it.
  return jest.requireActual(path.join(PLUGINS, dir, 'index.ts')).plugin
}

/** What the provider answers, or `[]` for a throw: neither saves nor removes anything. */
async function listOrNothing(dir: string): Promise<string[]> {
  const provider = await loadPlugin(dir).text!.createProvider(BASE_URL)
  return provider.getAvailableModels('test-key').catch(() => [])
}

it('covers the bundled chat providers', () => {
  expect(CHAT_PLUGINS).toEqual(expect.arrayContaining(['qtap-plugin-google', 'qtap-plugin-z-ai', 'qtap-plugin-nanogpt']))
})

describe.each(CHAT_PLUGINS)('%s', (dir) => {
  it('lists nothing when the server cannot be reached', async () => {
    fetchSpy.mockRejectedValue(new TypeError('fetch failed'))
    await expect(listOrNothing(dir)).resolves.toEqual([])
    expect(fetchSpy).toHaveBeenCalled()
  })

  it('lists nothing when the key is refused', async () => {
    fetchSpy.mockImplementation(async () => json(401, { error: { message: 'refused' } }))
    await expect(listOrNothing(dir)).resolves.toEqual([])
    expect(fetchSpy).toHaveBeenCalled()
  })
})

describe('Z.AI', () => {
  it('adds its static catalog to a list the provider gave', async () => {
    fetchSpy.mockImplementation(async () =>
      json(200, { object: 'list', data: [{ id: 'glm-99-invented' }, { id: 'cogview-5' }] }),
    )
    await expect(new ZAIProvider().getAvailableModels('test-key')).resolves.toEqual(
      ['glm-99-invented', ...STATIC_CHAT_MODEL_IDS].sort(),
    )
  })

  it('still gives the static catalog where a list is only shown', async () => {
    fetchSpy.mockRejectedValue(new TypeError('fetch failed'))
    await expect(loadPlugin('qtap-plugin-z-ai').text!.getAvailableModels('test-key')).resolves.toEqual(STATIC_CHAT_MODEL_IDS)
  })
})
