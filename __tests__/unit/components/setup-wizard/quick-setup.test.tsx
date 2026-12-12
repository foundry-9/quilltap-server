/**
 * Quick Setup: one page that takes a name, a key and a chat model, then
 * creates the operator's profile and the basic profiles, starts the embedding
 * jobs and hands over. These tests walk it with the server calls mocked.
 */

import React from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { QuickSetup } from '@/components/setup-wizard/QuickSetup'
import type { ProviderInfo } from '@/components/setup-wizard/useProviderWizardState'
import {
  createApiKey,
  updateApiKeyValue,
  fetchEmbeddingModels,
  fetchModels,
  fetchProviders,
  importApiKeyFile,
  listApiKeys,
  loadExistingConfig,
  startBuiltinEmbeddingJobs,
  testConnection,
} from '@/components/setup-wizard/wizard-api'
import { saveStackConfiguration } from '@/components/setup-wizard/save-configuration'
import { createUserProfile, hasUserCharacter } from '@/components/setup-wizard/user-profile'

jest.mock('@/components/setup-wizard/wizard-api', () => ({
  createApiKey: jest.fn(),
  fetchEmbeddingModels: jest.fn(),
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
  ModelSelector: ({ models, value, onChange, label }: {
    models: string[]; value: string; onChange: (v: string) => void; label?: string
  }) => (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">pick</option>
      {models.map((m) => <option key={m} value={m}>{m}</option>)}
    </select>
  ),
}))

function provider(id: string, displayName: string, embeddings: boolean): ProviderInfo {
  return {
    id,
    displayName,
    description: '',
    abbreviation: id.slice(0, 3),
    capabilities: { chat: true, imageGeneration: false, embeddings, webSearch: false },
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
  }
}

const EMPTY_CONFIG = {
  apiKeys: [],
  connectionProfiles: [],
  embeddingProfiles: [
    { id: 'emb-builtin', name: 'Built-in TF-IDF', provider: 'BUILTIN', apiKeyId: null, modelName: 'tfidf-bm25-v1', dimensions: null, isDefault: true },
  ],
  imageProfiles: [],
  chatSettings: {},
}

const finishButton = () => screen.getByRole('button', { name: 'Finish and Enter Quilltap' })

describe('QuickSetup', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    ;(fetchProviders as jest.Mock).mockResolvedValue([
      provider('ANTHROPIC', 'Anthropic', false),
      provider('OPENAI', 'OpenAI', true),
    ])
    ;(hasUserCharacter as jest.Mock).mockResolvedValue(false)
    ;(listApiKeys as jest.Mock).mockResolvedValue([])
    ;(loadExistingConfig as jest.Mock).mockResolvedValue(EMPTY_CONFIG)
    ;(fetchModels as jest.Mock).mockImplementation(async (id: string) =>
      id === 'ANTHROPIC' ? ['claude-a', 'claude-b'] : ['gpt-a']
    )
    ;(fetchEmbeddingModels as jest.Mock).mockResolvedValue([
      { id: 'embed-small', name: 'Embed Small', dimensions: 1536, description: '' },
    ])
    ;(testConnection as jest.Mock).mockResolvedValue({ valid: true })
    ;(createApiKey as jest.Mock).mockResolvedValue({ id: 'key-new' })
    ;(startBuiltinEmbeddingJobs as jest.Mock).mockResolvedValue(undefined)
    ;(saveStackConfiguration as jest.Mock).mockResolvedValue(undefined)
    ;(createUserProfile as jest.Mock).mockResolvedValue(undefined)
  })

  it('takes a name, a typed key and a model, then saves and starts the Built-in embedding jobs', async () => {
    const onComplete = jest.fn()
    renderWithQuery(<QuickSetup onComplete={onComplete} />)

    fireEvent.change(await screen.findByLabelText('What should we call you?'), { target: { value: ' Ada ' } })
    fireEvent.change(screen.getByLabelText('Anthropic'), { target: { value: 'sk-ant' } })
    expect(finishButton()).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Check Keys' }))
    const modelSelect = await screen.findByLabelText('Anthropic chat model', {}, { timeout: 4000 })
    expect(testConnection).toHaveBeenCalledWith({ provider: 'ANTHROPIC', apiKey: 'sk-ant' })
    expect(createApiKey).toHaveBeenCalledWith('ANTHROPIC', 'Anthropic (Quick Setup)', 'sk-ant')

    await screen.findByRole('option', { name: 'claude-b' })
    fireEvent.change(modelSelect, { target: { value: 'claude-b' } })
    await waitFor(() => expect(finishButton()).toBeEnabled())
    fireEvent.click(finishButton())

    await waitFor(() => expect(onComplete).toHaveBeenCalled(), { timeout: 4000 })
    expect(createUserProfile).toHaveBeenCalledWith('Ada', expect.objectContaining({ id: 'resident' }))
    expect(saveStackConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKeyIds: { ANTHROPIC: 'key-new' },
        chatConfig: { provider: 'ANTHROPIC', model: 'claude-b' },
        cheapConfig: { strategy: 'PROVIDER_CHEAPEST' },
        embeddingConfig: null,
        imageConfig: null,
      })
    )
    // Anthropic offers no embeddings: Built-in stays, and its jobs are started
    expect(startBuiltinEmbeddingJobs).toHaveBeenCalledWith('emb-builtin')
  })

  it('never overwrites a key it reused: checking a different key afterwards stores a new one (#646)', async () => {
    // Another session already stored this key; the server answered it instead of storing a copy.
    ;(createApiKey as jest.Mock).mockResolvedValueOnce({ id: 'key-earlier', reused: true })
    renderWithQuery(<QuickSetup onComplete={() => {}} />)

    fireEvent.change(await screen.findByLabelText('Anthropic'), { target: { value: 'sk-ant' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check Keys' }))
    await waitFor(() => expect(createApiKey).toHaveBeenCalledTimes(1), { timeout: 4000 })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check Keys' })).toBeDisabled(), { timeout: 4000 })

    fireEvent.change(screen.getByLabelText('Anthropic'), { target: { value: 'sk-ant-other' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check Keys' }))
    await waitFor(() => expect(createApiKey).toHaveBeenCalledTimes(2), { timeout: 4000 })
    expect(createApiKey).toHaveBeenLastCalledWith('ANTHROPIC', 'Anthropic (Quick Setup)', 'sk-ant-other')
    expect(updateApiKeyValue).not.toHaveBeenCalled()
  })

  it('stores nothing for a key the provider refuses', async () => {
    ;(testConnection as jest.Mock).mockResolvedValue({ valid: false, error: 'No such key' })
    renderWithQuery(<QuickSetup onComplete={() => {}} />)

    fireEvent.change(await screen.findByLabelText('OpenAI'), { target: { value: 'sk-bad' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check Keys' }))

    expect(await screen.findByText('No such key')).toBeInTheDocument()
    expect(createApiKey).not.toHaveBeenCalled()
    expect(finishButton()).toBeDisabled()
  })

  it('uses imported keys, skips the name when a profile exists, and picks the embedding model', async () => {
    ;(hasUserCharacter as jest.Mock).mockResolvedValue(true)
    ;(listApiKeys as jest.Mock)
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ id: 'key-o', provider: 'OPENAI', label: 'Personal', isActive: true }])
    ;(importApiKeyFile as jest.Mock).mockResolvedValue({ imported: 1, skipped: 0, errors: [] })
    const onComplete = jest.fn()
    renderWithQuery(<QuickSetup onComplete={onComplete} />)

    const fileInput = await screen.findByLabelText('Key file')
    expect(screen.queryByLabelText('What should we call you?')).not.toBeInTheDocument()
    const file = new File([JSON.stringify({ format: 'quilltap-apikeys' })], 'keys.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: async () => JSON.stringify({ format: 'quilltap-apikeys' }) })
    fireEvent.change(fileInput, { target: { files: [file] } })
    const passphrase = screen.getByLabelText("The file's passphrase")
    await waitFor(() => expect(passphrase).toBeEnabled())
    fireEvent.change(passphrase, { target: { value: 'open sesame' } })
    fireEvent.click(screen.getByRole('button', { name: 'Import Keys' }))

    expect(await screen.findByText('1 key brought aboard.', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(importApiKeyFile).toHaveBeenCalledWith({ format: 'quilltap-apikeys' }, 'open sesame')

    await screen.findByRole('option', { name: 'gpt-a' })
    fireEvent.change(screen.getByLabelText('OpenAI chat model'), { target: { value: 'gpt-a' } })
    await screen.findByRole('option', { name: 'OpenAI — Embed Small' })
    await waitFor(() => expect(finishButton()).toBeEnabled())
    fireEvent.click(finishButton())

    await waitFor(() => expect(onComplete).toHaveBeenCalled(), { timeout: 4000 })
    expect(createUserProfile).not.toHaveBeenCalled()
    expect(saveStackConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKeyIds: { OPENAI: 'key-o' },
        chatConfig: { provider: 'OPENAI', model: 'gpt-a' },
        embeddingConfig: { provider: 'OPENAI', model: 'embed-small', dimensions: 1536 },
      })
    )
    // A new default embedding profile starts its own jobs when saved
    expect(startBuiltinEmbeddingJobs).not.toHaveBeenCalled()
  })

  it('shows Step 3 of 3 above its heading only when first run passes the step', async () => {
    const { unmount } = renderWithQuery(<QuickSetup onComplete={jest.fn()} firstRunStep={3} />)
    await screen.findByRole('heading', { name: 'The Express Route' }, { timeout: 4000 })
    expect(screen.getByText('Step 3 of 3')).toBeTruthy()
    unmount()

    renderWithQuery(<QuickSetup onComplete={jest.fn()} />)
    await screen.findByRole('heading', { name: 'The Express Route' }, { timeout: 4000 })
    expect(screen.queryByText(/^Step \d of 3$/)).toBeNull()
  })
})
