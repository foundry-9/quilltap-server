/**
 * The three profile editors read their providers from the provider catalogue
 * (`GET /api/v1/providers`, through `useProvidersQuery`) and keep no built-in
 * list of their own. When that read fails, the provider picker gives way to an
 * `ErrorAlert` whose Retry reads it again; nothing stale stands in.
 */

import React from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConnectionProfileEditor } from '@/components/profiles/ConnectionProfileEditor'
import { EmbeddingProfileEditor } from '@/components/profiles/EmbeddingProfileEditor'
import { keyRequirement, providersForKind, takesBaseUrl, defaultBaseUrl } from '@/components/profiles/provider-facts'
import { ProfileEditorHarness } from '../../../helpers/profile-editor'
import { findProvider } from '@/components/providers/find-provider'
import { providersLoadErrorMessage } from '@/lib/hooks/use-profiles'
import type { ImageProfileRow } from '@/lib/hooks/use-profiles'
import { renderWithQuery } from '../../../helpers/renderWithQuery'

jest.mock('@/lib/fetch-helpers', () => ({
  fetchJson: jest.fn(async () => ({ ok: true, data: {} })),
}))

jest.mock('@/components/tags/tag-editor', () => ({
  TagEditor: () => null,
}))

const mockFetch = global.fetch as jest.Mock

const LOAD_ERROR = 'The roster of providers could not be fetched (Failed to fetch providers).'

/** The connection editor as its host mounts it, with no providers read. */
function ConnectionHarness({ onRetry, error }: { onRetry: () => void; error: string | null }) {
  return (
    <ConnectionProfileEditor
      profile={null}
      providers={[]}
      providersLoadError={error}
      onRetryProviders={onRetry}
      apiKeys={[]}
      profiles={[]}
      onClose={() => {}}
      onSaved={() => {}}
    />
  )
}

describe('the connection profile editor', () => {
  it('shows the load error with Retry in place of the provider picker', async () => {
    const user = userEvent.setup()
    const onRetry = jest.fn()
    renderWithQuery(<ConnectionHarness onRetry={onRetry} error={LOAD_ERROR} />)

    const alert = screen.getByText(LOAD_ERROR).closest('.qt-alert-error') as HTMLElement
    expect(alert).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /Provider/ })).not.toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('offers no built-in providers when the list is empty', () => {
    renderWithQuery(<ConnectionHarness onRetry={jest.fn()} error={null} />)
    const picker = screen.getByRole('combobox', { name: /Provider/ })
    expect(within(picker).queryAllByRole('option')).toHaveLength(0)
  })
})

describe('the embedding profile editor', () => {
  it('shows the load error with Retry in place of the provider picker', async () => {
    const user = userEvent.setup()
    const onRetry = jest.fn()
    renderWithQuery(
      <EmbeddingProfileEditor
        profile={null}
        providers={[]}
        providersLoadError={LOAD_ERROR}
        onRetryProviders={onRetry}
        apiKeys={[]}
        profiles={[]}
        onClose={jest.fn()}
        onSaved={jest.fn()}
      />,
    )
    const alert = screen.getByText(LOAD_ERROR).closest('.qt-alert-error') as HTMLElement
    expect(screen.queryByRole('combobox', { name: /Provider/ })).not.toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('takes its providers and their needs from the catalogue rows', () => {
    const rows = [
      { name: 'OPENAI', displayName: 'OpenAI', kinds: ['chat', 'image', 'embedding'], configRequirements: { requiresApiKey: true, requiresBaseUrl: false } },
      { name: 'ANTHROPIC', displayName: 'Anthropic', kinds: ['chat'], configRequirements: { requiresApiKey: true, requiresBaseUrl: false } },
      { name: 'LLAMA_CPP', displayName: 'llama.cpp', kinds: ['chat', 'embedding'], configRequirements: { requiresApiKey: false, acceptsApiKey: true, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:9931' } },
    ]
    const listed = providersForKind(rows, 'embedding')
    expect(listed.map((row) => ({
      name: row.name,
      displayName: row.displayName,
      key: keyRequirement(row),
      requiresBaseUrl: takesBaseUrl(row),
      baseUrlDefault: defaultBaseUrl(row),
    }))).toEqual([
      { name: 'OPENAI', displayName: 'OpenAI', key: 'required', requiresBaseUrl: false, baseUrlDefault: undefined },
      { name: 'LLAMA_CPP', displayName: 'llama.cpp', key: 'optional', requiresBaseUrl: true, baseUrlDefault: 'http://localhost:9931' },
    ])
  })
})

describe('the image profile editor', () => {
  const CATALOGUE = [
    { name: 'ANTHROPIC', displayName: 'Anthropic', kinds: ['chat'], legacyNames: [], imageModels: [] },
    { name: 'GOOGLE', displayName: 'Google Gemini', kinds: ['chat', 'image'], legacyNames: ['GOOGLE_IMAGEN'], imageModels: [{ id: 'imagen-4' }] },
    { name: 'OPENAI', displayName: 'OpenAI', kinds: ['chat', 'image', 'embedding'], legacyNames: [], imageModels: [{ id: 'gpt-image-2' }, { id: 'dall-e-3' }] },
  ]
  let providersFail = true

  beforeEach(() => {
    providersFail = true
    mockFetch.mockReset()
    mockFetch.mockImplementation(async (url: string) => {
      const json = (status: number, body: unknown) => ({ ok: status < 400, status, statusText: '', json: async () => body })
      if (url === '/api/v1/providers') {
        return providersFail ? json(500, { error: 'Failed to fetch providers' }) : json(200, { providers: CATALOGUE })
      }
      if (url === '/api/v1/api-keys') return json(200, { apiKeys: [] })
      if (url === '/api/v1/image-profiles') return json(200, { profiles: [] })
      if (String(url).includes('action=list-models')) return json(200, { models: [], source: 'builtin' })
      if (String(url).includes('action=options-schema')) return json(200, { optionsSchema: null, loraSupport: null })
      return json(200, {})
    })
  })

  it('shows the load error with Retry, and Retry brings the catalogue\'s image providers', async () => {
    const user = userEvent.setup()
    renderWithQuery(<ProfileEditorHarness request={{ kind: 'image' }} />)
    await user.click(screen.getByRole('button', { name: 'Open editor' }))

    const message = await screen.findByText(LOAD_ERROR, undefined, { timeout: 4000 })
    expect(screen.queryByRole('combobox', { name: 'Provider *' })).not.toBeInTheDocument()

    providersFail = false
    await user.click(within(message.closest('.qt-alert-error') as HTMLElement).getByRole('button', { name: 'Retry' }))

    const picker = await screen.findByRole('combobox', { name: 'Provider *' }, { timeout: 4000 })
    await waitFor(() => {
      expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['Google Gemini', 'OpenAI'])
    }, { timeout: 4000 })
  })

  it('opens a GOOGLE_IMAGEN profile on Google, as before', async () => {
    providersFail = false
    const legacy = { id: 'img-1', name: 'Old Imagen', provider: 'GOOGLE_IMAGEN', modelName: 'imagen-4', parameters: {}, isDefault: false } as unknown as ImageProfileRow
    const user = userEvent.setup()
    renderWithQuery(<ProfileEditorHarness request={{ kind: 'image', profile: legacy }} />)
    await user.click(screen.getByRole('button', { name: 'Open editor' }))
    const picker = await screen.findByRole('combobox', { name: 'Provider *' }, { timeout: 4000 })
    await waitFor(() => expect((picker as HTMLSelectElement).value).toBe('GOOGLE'), { timeout: 4000 })
  })
})

describe('provider lookups on the client', () => {
  it('resolve a legacy name to the provider that lists it, ignoring case', () => {
    const providers = [
      { name: 'OPENAI', legacyNames: [] },
      { name: 'GOOGLE', legacyNames: ['GOOGLE_IMAGEN'] },
    ]
    expect(findProvider(providers, 'GOOGLE')?.name).toBe('GOOGLE')
    expect(findProvider(providers, 'GOOGLE_IMAGEN')?.name).toBe('GOOGLE')
    expect(findProvider(providers, 'google_imagen')?.name).toBe('GOOGLE')
    expect(findProvider(providers, 'VOYAGE')).toBeUndefined()
  })

  it('word the load error once, for every editor', () => {
    expect(providersLoadErrorMessage(null)).toBeNull()
    expect(providersLoadErrorMessage(new Error('Failed to fetch providers'))).toBe(LOAD_ERROR)
  })
})
