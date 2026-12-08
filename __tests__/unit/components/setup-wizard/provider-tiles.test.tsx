/**
 * The provider tile beside each provider in Quick Setup and the setup wizard
 * (#481). All six places draw it the same way: `ProviderIcon` (the plugin's
 * icon from the provider catalogue first, else its abbreviation) on a neutral
 * `qt-badge-secondary` tile. No inline style (plugin `colors` were Tailwind
 * class names, which an inline `backgroundColor` drops) and no per-provider
 * `qt-badge-provider-*` class (the five there were are gone).
 */

import React from 'react'
import { screen, waitFor } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { QuickSetup } from '@/components/setup-wizard/QuickSetup'
import { ProviderSelectionStep } from '@/components/setup-wizard/steps/ProviderSelectionStep'
import { ApiKeyEntryStep } from '@/components/setup-wizard/steps/ApiKeyEntryStep'
import { ModelSelectionStep } from '@/components/setup-wizard/steps/ModelSelectionStep'
import { EmbeddingProviderStep } from '@/components/setup-wizard/steps/EmbeddingProviderStep'
import { ImageProviderStep } from '@/components/setup-wizard/steps/ImageProviderStep'
import {
  INITIAL_WIZARD_STATE,
  type ProviderInfo,
  type WizardState,
} from '@/components/setup-wizard/useProviderWizardState'
import {
  fetchEmbeddingModels,
  fetchImageModels,
  fetchModels,
  fetchProviders,
  listApiKeys,
  loadExistingConfig,
} from '@/components/setup-wizard/wizard-api'
import { hasUserCharacter } from '@/components/setup-wizard/user-profile'

jest.mock('@/components/setup-wizard/wizard-api', () => ({
  createApiKey: jest.fn(),
  fetchEmbeddingModels: jest.fn(),
  fetchImageModels: jest.fn(),
  fetchModels: jest.fn(),
  fetchProviders: jest.fn(),
  importApiKeyFile: jest.fn(),
  listApiKeys: jest.fn(),
  loadExistingConfig: jest.fn(),
  startBuiltinEmbeddingJobs: jest.fn(),
  testConnection: jest.fn(),
  updateApiKeyValue: jest.fn(),
}))
jest.mock('@/components/setup-wizard/save-configuration', () => ({
  saveStackConfiguration: jest.fn(),
  existingProfilesFrom: jest.fn(() => ({
    existingProfiles: {},
    takenProfileNames: { connection: [], embedding: [], image: [] },
  })),
}))
jest.mock('@/components/setup-wizard/user-profile', () => ({
  ARCHETYPES: [{ id: 'resident', label: 'The Resident', description: 'd', personality: 'p' }],
  DEFAULT_ARCHETYPE_ID: 'resident',
  createUserProfile: jest.fn(),
  hasUserCharacter: jest.fn(),
}))
jest.mock('@/components/ui/icon', () => ({
  Icon: ({ title }: { title?: string }) => <span>{title}</span>,
}))
jest.mock('@/components/settings/model-selector', () => ({
  ModelSelector: ({ label }: { label?: string }) => <select aria-label={label} />,
}))

/** A provider as `GET /api/v1/providers` lists it. */
function provider(id: string, displayName: string, withIcon: boolean): ProviderInfo {
  return {
    id,
    displayName,
    description: `${displayName} description`,
    abbreviation: id.slice(0, 3),
    icon: withIcon ? { viewBox: '0 0 24 24', paths: [{ d: 'M12 2L3 7.5v9L12 22l9-5.5v-9L12 2z', fill: 'currentColor' }] } : null,
    capabilities: { chat: true, imageGeneration: true, embeddings: true, webSearch: false },
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
  }
}

// One provider with plugin icon data, one without, and one with no house class of any kind.
const PROVIDERS = [
  provider('ANTHROPIC', 'Anthropic', true),
  provider('OPENAI', 'OpenAI', false),
  provider('WIDGETWORKS', 'Widgetworks', false),
]
const IDS = PROVIDERS.map((p) => p.id)

const STATE: WizardState = {
  ...INITIAL_WIZARD_STATE,
  availableProviders: PROVIDERS,
  selectedProviders: IDS,
  availableModels: Object.fromEntries(IDS.map((id) => [id, ['model-a']])),
}

/** Every provider tile drawn inside `container`, by provider id. */
function tiles(container: HTMLElement): Map<string, HTMLElement> {
  const found = new Map<string, HTMLElement>()
  container.querySelectorAll<HTMLElement>('[data-provider-tile]').forEach((el) => {
    found.set(el.dataset.providerTile ?? '', el)
  })
  return found
}

/** The tiles once the provider catalogue has loaded (the plugin's icon replaces the abbreviation). */
async function expectClassTiles(container: HTMLElement): Promise<void> {
  await waitFor(
    () => expect(tiles(container).get('ANTHROPIC')?.querySelector('path')).not.toBeNull(),
    { timeout: 4000 },
  )
  const byId = tiles(container)
  expect([...byId.keys()].sort()).toEqual([...IDS].sort())
  for (const [id, tile] of byId) {
    expect(tile).toHaveClass('qt-badge-secondary')
    expect(tile.className).not.toMatch(/qt-badge-provider-/)
    expect(tile.getAttribute('style')).toBeNull()
    expect(tile.querySelector('[style]')).toBeNull()
    // ProviderIcon draws an SVG: the plugin's icon, or the abbreviation in a circle
    expect(tile.querySelector('svg')).not.toBeNull()
    if (id !== 'ANTHROPIC') {
      expect(tile.textContent).toBe(id.slice(0, 3))
    }
  }
  // The plugin's own icon data is used when it has some
  expect(byId.get('ANTHROPIC')?.querySelector('path')?.getAttribute('d')).toBe('M12 2L3 7.5v9L12 22l9-5.5v-9L12 2z')
}

const dispatch = jest.fn()

beforeEach(() => {
  jest.resetAllMocks()
  // The provider catalogue ProviderIcon reads (`useProviders`)
  ;(global.fetch as jest.Mock).mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ providers: PROVIDERS.map((p) => ({ ...p, name: p.id, type: 'llm' })) }),
  }))
  ;(fetchProviders as jest.Mock).mockResolvedValue(PROVIDERS)
  ;(fetchModels as jest.Mock).mockResolvedValue(['model-a'])
  ;(fetchEmbeddingModels as jest.Mock).mockResolvedValue([])
  ;(fetchImageModels as jest.Mock).mockResolvedValue([])
  ;(listApiKeys as jest.Mock).mockResolvedValue([])
  ;(hasUserCharacter as jest.Mock).mockResolvedValue(false)
  ;(loadExistingConfig as jest.Mock).mockResolvedValue({
    apiKeys: [],
    connectionProfiles: [],
    embeddingProfiles: [],
    imageProfiles: [],
    chatSettings: {},
  })
})

describe('provider tiles in the setup wizard and Quick Setup (#481)', () => {
  it('ProviderSelectionStep', async () => {
    const { container } = renderWithQuery(<ProviderSelectionStep state={STATE} dispatch={dispatch} />)
    await expectClassTiles(container)
  })

  it('ApiKeyEntryStep', async () => {
    const { container } = renderWithQuery(<ApiKeyEntryStep state={STATE} dispatch={dispatch} />)
    await expectClassTiles(container)
  })

  it('ModelSelectionStep', async () => {
    const { container } = renderWithQuery(<ModelSelectionStep state={STATE} dispatch={dispatch} />)
    await expectClassTiles(container)
  })

  it('EmbeddingProviderStep', async () => {
    const { container } = renderWithQuery(<EmbeddingProviderStep state={STATE} dispatch={dispatch} />)
    await expectClassTiles(container)
  })

  it('ImageProviderStep', async () => {
    const { container } = renderWithQuery(<ImageProviderStep state={STATE} dispatch={dispatch} />)
    await expectClassTiles(container)
  })

  it('QuickSetup', async () => {
    const { container } = renderWithQuery(<QuickSetup onComplete={jest.fn()} />)
    await screen.findByLabelText('Widgetworks', {}, { timeout: 4000 })
    await waitFor(() => expect(tiles(container).size).toBe(IDS.length), { timeout: 4000 })
    await expectClassTiles(container)
  })
})
