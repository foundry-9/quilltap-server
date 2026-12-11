/**
 * The one profile editor (refactor-4-17-profile-kernel.md §5.13): what it does
 * the same way for every kind, opened as the app opens it, through
 * `ProfileEditorHost` and `useProfileEditor()`.
 *
 * Pinned here are the three changes the shell makes on purpose — the key
 * field chooses the only key a provider needs, an image provider whose plugin
 * needs an address gets the Base URL field, and every kind has a Test button
 * through the provider door's probe — and what the image and embedding
 * editors gain from it: the typed-work guard (#516) and the taken-name note.
 */

import React from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { clickBackdrop } from '../../../helpers/dialog-draft'
import { ProfileEditorHarness } from '../../../helpers/profile-editor'
import { fetchJson } from '@/lib/fetch-helpers'

jest.mock('@/lib/fetch-helpers', () => ({ fetchJson: jest.fn() }))
jest.mock('@/components/tags/tag-editor', () => ({ TagEditor: () => null }))

const PROVIDERS = [
  {
    name: 'ACME_PAINT',
    displayName: 'Acme Paint',
    kinds: ['image'],
    imageModels: [{ id: 'acme-1' }],
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
  },
  {
    name: 'BRUSH',
    displayName: 'Brush',
    kinds: ['image'],
    imageModels: [{ id: 'brush-1' }],
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
  },
  {
    name: 'EASEL_LOCAL',
    displayName: 'Easel Local',
    kinds: ['image'],
    imageModels: [{ id: 'easel-1' }],
    configRequirements: { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:7860' },
  },
  {
    name: 'VECTORY',
    displayName: 'Vectory',
    kinds: ['embedding'],
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
  },
  {
    name: 'GABBLE',
    displayName: 'Gabble',
    kinds: ['chat'],
    capabilities: { chat: true, toolUse: true },
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
  },
]

const KEYS = [
  { id: 'key-acme', label: 'Acme key', provider: 'ACME_PAINT', isActive: true },
  { id: 'key-brush', label: 'Brush key', provider: 'BRUSH', isActive: true },
  { id: 'key-vectory', label: 'Vectory key', provider: 'VECTORY', isActive: true },
  { id: 'key-gabble', label: 'Gabble key', provider: 'GABBLE', isActive: true },
]

let imageProfiles: unknown[] = []
const mockFetch = global.fetch as jest.Mock

/** Parsed bodies of the requests made to `url` (exact, query included). */
function bodiesTo(url: string): Array<Record<string, unknown>> {
  return mockFetch.mock.calls
    .filter((call) => String(call[0]) === url && (call[1] as RequestInit | undefined)?.body)
    .map((call) => JSON.parse(String((call[1] as RequestInit).body)))
}

beforeEach(() => {
  jest.mocked(fetchJson).mockReset().mockResolvedValue({ ok: true, status: 201, data: {} })
  imageProfiles = []
  mockFetch.mockReset()
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const json = (data: unknown) => ({ ok: true, status: 200, json: async () => data })
    if (u === '/api/v1/providers') return json({ providers: PROVIDERS })
    if (u === '/api/v1/api-keys') return json({ apiKeys: KEYS })
    if (u === '/api/v1/image-profiles') return json({ profiles: imageProfiles })
    if (u === '/api/v1/models?action=probe') {
      return json(
        body.capability === 'embedding'
          ? { ok: true, capability: 'embedding', provider: body.provider, dimensions: 1024 }
          : { ok: true, capability: body.capability, provider: body.provider, message: 'API key is valid' },
      )
    }
    if (u === '/api/v1/models') return json({ provider: body.provider, models: [], source: 'builtin' })
    if (u.includes('action=options-schema')) return json({ optionsSchema: null, loraSupport: null })
    return json({ profiles: [] })
  })
})

async function open(request: Parameters<typeof ProfileEditorHarness>[0]['request']) {
  const user = userEvent.setup()
  renderWithQuery(<ProfileEditorHarness request={request} />)
  await user.click(screen.getByRole('button', { name: 'Open editor' }))
  const dialog = await screen.findByRole('dialog', undefined, { timeout: 4000 })
  return { user, dialog }
}

describe('the key field chooses the only key a provider needs', () => {
  it('on an image editor opened without a card, and again when the provider changes', async () => {
    const { user, dialog } = await open({ kind: 'image' })
    // A new image profile opens on OpenAI, which this catalogue lacks: nothing to choose.
    const provider = within(dialog).getByRole('combobox', { name: 'Provider *' })
    await user.selectOptions(provider, 'ACME_PAINT')
    expect(within(dialog).getByRole('combobox', { name: 'API Key *' })).toHaveValue('key-acme')
    await user.selectOptions(provider, 'BRUSH')
    expect(within(dialog).getByRole('combobox', { name: 'API Key *' })).toHaveValue('key-brush')
  })

  it('on a connection editor opened from the By kind list', async () => {
    const { user, dialog } = await open({ kind: 'connection' })
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Provider *' }), 'GABBLE')
    expect(within(dialog).getByRole('combobox', { name: 'API Key *' })).toHaveValue('key-gabble')
  })

  it('on an embedding editor, from its first provider', async () => {
    const { dialog } = await open({ kind: 'embedding' })
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'API Key *' })).toHaveValue('key-vectory'))
  })
})

describe('an image provider whose plugin needs an address', () => {
  it('gets the Base URL field, filled with its default, and the address reaches the list, the probe and the save', async () => {
    const { user, dialog } = await open({ kind: 'image', provider: 'EASEL_LOCAL' })
    const baseUrl = within(dialog).getByRole('textbox', { name: 'Base URL *' })
    expect(baseUrl).toHaveValue('http://localhost:7860')
    await user.clear(baseUrl)
    await user.type(baseUrl, 'http://studio.local:7860')

    await user.click(within(dialog).getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(bodiesTo('/api/v1/models?action=probe')).toHaveLength(1))
    expect(bodiesTo('/api/v1/models?action=probe')[0]).toMatchObject({ capability: 'image', baseUrl: 'http://studio.local:7860' })
    await waitFor(() =>
      expect(bodiesTo('/api/v1/models').some((b) => b.baseUrl === 'http://studio.local:7860')).toBe(true),
    )

    await user.type(within(dialog).getByRole('textbox', { name: 'Name *' }), 'Studio')
    await user.click(within(dialog).getByRole('button', { name: 'Create Profile' }))
    await waitFor(() => expect(fetchJson).toHaveBeenCalled())
    const [url, init] = jest.mocked(fetchJson).mock.calls[0]
    expect(url).toBe('/api/v1/image-profiles')
    expect(JSON.parse(String(init?.body))).toMatchObject({ provider: 'EASEL_LOCAL', baseUrl: 'http://studio.local:7860' })
  })

  it('an image provider that takes no address shows no Base URL field', async () => {
    const { dialog } = await open({ kind: 'image', provider: 'ACME_PAINT' })
    expect(within(dialog).queryByRole('textbox', { name: /Base URL/ })).not.toBeInTheDocument()
  })
})

describe('the Test button', () => {
  it('probes an image provider with the chosen key and says what it answered', async () => {
    const { user, dialog } = await open({ kind: 'image', provider: 'ACME_PAINT' })
    await user.click(within(dialog).getByRole('button', { name: 'Test' }))
    expect(await within(dialog).findByText('API key is valid')).toBeInTheDocument()
    expect(bodiesTo('/api/v1/models?action=probe')[0]).toMatchObject({ capability: 'image', provider: 'ACME_PAINT', apiKeyId: 'key-acme' })
  })

  it('probes an embedding provider with its model, once a model is chosen', async () => {
    const { user, dialog } = await open({ kind: 'embedding', provider: 'VECTORY' })
    const test = within(dialog).getByRole('button', { name: 'Test' })
    expect(test).toBeDisabled()
    await user.type(within(dialog).getByRole('textbox', { name: 'Model *' }), 'vec-large')
    await user.click(test)
    expect(await within(dialog).findByText(/1024-dimension vectors/)).toBeInTheDocument()
    expect(bodiesTo('/api/v1/models?action=probe')[0]).toMatchObject({
      capability: 'embedding',
      provider: 'VECTORY',
      apiKeyId: 'key-vectory',
      modelName: 'vec-large',
    })
  })
})

describe('what the image and embedding editors gain from the shell', () => {
  it.each([
    ['image', 'ACME_PAINT'],
    ['embedding', 'VECTORY'],
  ] as const)('the %s editor keeps typed work when a stray click lands on the backdrop (#516)', async (kind, provider) => {
    const { user, dialog } = await open({ kind, provider })
    await user.type(within(dialog).getByRole('textbox', { name: 'Name *' }), 'Night shift')
    clickBackdrop(dialog)
    const still = screen.getByRole('dialog')
    expect(within(still).getByRole('textbox', { name: 'Name *' })).toHaveValue('Night shift')
  })

  it('an untouched image editor still closes on a backdrop click', async () => {
    const { dialog } = await open({ kind: 'image', provider: 'ACME_PAINT' })
    clickBackdrop(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('says a name is taken before the save, ignoring capitals and spaces', async () => {
    imageProfiles = [{ id: 'img-1', name: 'Gallery', provider: 'ACME_PAINT', modelName: 'acme-1', parameters: {}, isDefault: false }]
    const { user, dialog } = await open({ kind: 'image', provider: 'ACME_PAINT' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Name *' }), ' gallery ')
    expect(within(dialog).getByText('Another image profile already bears this name. Names must be unique.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Create Profile' })).toBeDisabled()
  })
})
