/**
 * The image profile editor's key field and the image list's missing-key
 * warning follow the provider's `configRequirements` (profile-kernel spec
 * §5.8), as the connection editor's do. A provider that needs a key — every
 * bundled image provider — keeps the field, requires it, and the list warns
 * when a profile has none; a plugin whose provider needs no key saves without
 * one and is not flagged.
 */

import React from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { ProfileEditorHarness } from '../../../helpers/profile-editor'
import ImageProfilesTab from '@/components/settings/image-profiles-tab'
import type { ImageProfileRow } from '@/lib/hooks/use-profiles'

jest.mock('@/hooks/useAutoAssociate', () => ({ useAutoAssociate: () => () => undefined }))

const PROVIDERS = [
  { name: 'ACME_PAINT', displayName: 'Acme Paint', abbreviation: 'ACM', kinds: ['image'], imageModels: [{ id: 'acme-1' }], configRequirements: { requiresApiKey: true } },
  { name: 'EASEL', displayName: 'Easel', abbreviation: 'EAS', kinds: ['image'], imageModels: [{ id: 'easel-1' }], configRequirements: { requiresApiKey: false } },
]

let profiles: Partial<ImageProfileRow>[] = []
let saved: unknown[] = []

beforeEach(() => {
  jest.resetAllMocks()
  profiles = []
  saved = []
  ;(global.fetch as jest.Mock).mockImplementation(async (url: string, init?: RequestInit) => {
    const u = String(url)
    if (init?.method === 'POST' && u.endsWith('/api/v1/image-profiles')) {
      saved.push(JSON.parse(String(init.body)))
      return { ok: true, status: 201, json: async () => ({}) }
    }
    const body = u.includes('/api/v1/providers')
      ? { providers: PROVIDERS }
      : u.includes('/api/v1/models')
        ? { models: [], source: 'builtin' }
        : u.includes('action=options-schema')
          ? { optionsSchema: null, loraSupport: null }
          : u.includes('/api/v1/api-keys')
            ? { apiKeys: [] }
            : { profiles }
    return { ok: true, status: 200, json: async () => body }
  })
})

async function openOn(provider: string) {
  renderWithQuery(<ProfileEditorHarness request={{ kind: 'image', provider }} />)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open editor' }))
  const picker = await screen.findByRole('combobox', { name: 'Provider *' }, { timeout: 4000 })
  await waitFor(() => expect((picker as HTMLSelectElement).value).toBe(provider), { timeout: 4000 })
}

describe('the image profile editor', () => {
  it('keeps the key field and requires a key for a provider that needs one', async () => {
    const user = userEvent.setup()
    await openOn('ACME_PAINT')
    const keyPicker = screen.getByRole('combobox', { name: 'API Key *' })
    expect(within(keyPicker).getByRole('option', { name: 'Select an API Key' })).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'Name *' }), 'Acme')
    await user.click(screen.getByRole('button', { name: 'Create Profile' }))
    expect(await screen.findByText('API key is required')).toBeInTheDocument()
    expect(saved).toEqual([])
  })

  it('hides the key field and saves without a key for a provider that needs none', async () => {
    const user = userEvent.setup()
    await openOn('EASEL')
    expect(screen.queryByRole('combobox', { name: /^API Key/ })).not.toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'Name *' }), 'Easel')
    await user.click(screen.getByRole('button', { name: 'Create Profile' }))
    await waitFor(() => expect(saved).toHaveLength(1), { timeout: 4000 })
    expect(saved[0]).toMatchObject({ provider: 'EASEL', apiKeyId: '' })
    expect(screen.queryByText('API key is required')).not.toBeInTheDocument()
  })
})

describe('the image profile list', () => {
  const listed = (id: string, provider: string): Partial<ImageProfileRow> => ({
    id, name: `Profile ${id}`, provider, modelName: 'm', isDefault: false, parameters: {}, apiKey: null,
  })

  it('warns of a missing key only where the provider needs one', async () => {
    profiles = [listed('needs', 'ACME_PAINT'), listed('free', 'EASEL'), listed('gone', 'GONE_PAINT')]
    renderWithQuery(<ImageProfilesTab />)
    await screen.findByText('Profile needs', undefined, { timeout: 4000 })
    // Let the provider list arrive before judging the warnings.
    await waitFor(() => expect(screen.getAllByText(/No API Key/)).toHaveLength(2), { timeout: 4000 })
    const card = (name: string) => screen.getByText(name).closest('.qt-bg-card') as HTMLElement
    expect(within(card('Profile needs')).getByText(/No API Key/)).toBeInTheDocument()
    expect(within(card('Profile gone')).getByText(/No API Key/)).toBeInTheDocument()
    expect(within(card('Profile free')).queryByText(/No API Key/)).not.toBeInTheDocument()
  })
})
