/**
 * #255 — a refused save (and a failed probe) is said in the dialog.
 * #294 — a new profile reopens clean: no earlier error carried over.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithQuery } from '../../../../helpers/renderWithQuery'
import React from 'react'
import { ProfileEditorHarness } from '../../../../helpers/profile-editor'
import type { ProviderConfig } from '@/components/settings/connection-profiles/types'
import { fetchJson } from '@/lib/fetch-helpers'

jest.mock('@/lib/fetch-helpers', () => ({ fetchJson: jest.fn() }))
jest.mock('@/components/tags/tag-editor', () => ({ TagEditor: () => null }))

const mockFetchJson = fetchJson as jest.Mock

const PROVIDERS = [
  {
    name: 'OLLAMA',
    displayName: 'Ollama',
    configRequirements: { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:11434' },
    capabilities: { chat: true, toolUse: true },
  },
] as unknown as ProviderConfig[]

/** The editor host, with a button that opens a new profile on Ollama. */
function Host() {
  return <ProfileEditorHarness request={{ kind: 'connection', provider: 'OLLAMA' }} label="New profile" />
}

/** The lists the host's editor reads: the catalogue, no keys, no profiles. */
function serveLists() {
  ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () =>
      String(url) === '/api/v1/providers'
        ? { providers: PROVIDERS }
        : String(url) === '/api/v1/api-keys'
          ? { apiKeys: [] }
          : { profiles: [] },
  }))
}

describe('connection profile modal failures', () => {
  beforeEach(() => {
    mockFetchJson.mockReset()
    serveLists()
  })

  it('shows a refused save, and a fresh opening does not', async () => {
    mockFetchJson.mockResolvedValue({ ok: false, error: 'The name is spoken for' })
    renderWithQuery(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'New profile' }))

    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Mine' } })
    fireEvent.change(screen.getByLabelText('Model *'), { target: { value: 'gpt-5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Profile' }))
    expect(await screen.findByText('The name is spoken for')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'New profile' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create Profile' })).toBeInTheDocument())
    expect(screen.queryByText('The name is spoken for')).toBeNull()
  })
})
