/**
 * #516 — the connection-profile dialog keeps what was typed when a stray click
 * lands on the backdrop. Its close handler resets the form, so before the
 * `dirty` guard the draft was gone.
 */

import React from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../../helpers/renderWithQuery'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import { useConnectionProfileModal } from '@/components/settings/connection-profiles/useConnectionProfileModal'
import type { ProviderConfig } from '@/components/settings/connection-profiles/types'
import { fetchJson } from '@/lib/fetch-helpers'

jest.mock('@/lib/fetch-helpers', () => ({ fetchJson: jest.fn() }))
jest.mock('@/components/tags/tag-editor', () => ({ TagEditor: () => null }))

const PROVIDERS = [
  {
    name: 'OLLAMA',
    displayName: 'Ollama',
    configRequirements: { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:11434' },
    capabilities: { chat: true, toolUse: true },
  },
] as unknown as ProviderConfig[]

function Host({ provider }: { provider?: string }) {
  const { modal, openNew } = useConnectionProfileModal({ profiles: [], apiKeys: [], providers: PROVIDERS, onSuccess: () => {} })
  return (
    <>
      <button type="button" onClick={() => openNew(provider)}>
        New profile
      </button>
      {modal}
    </>
  )
}

describe('connection profile dialog: typed work survives a backdrop click (#516)', () => {
  beforeEach(() => jest.mocked(fetchJson).mockReset().mockResolvedValue({ ok: true, status: 200, data: {} }))

  it('keeps the draft open after a mousedown on the overlay', async () => {
    renderWithQuery(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'New profile' }))
    const dialog = await screen.findByRole('dialog', { name: 'Create Connection Profile' })
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Night shift' } })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog', { name: 'Create Connection Profile' })
    expect(within(still).getByLabelText(/^Name/)).toHaveValue('Night shift')
  })

  it('a provider preselected on opening is not a change: the backdrop still closes it', async () => {
    renderWithQuery(<Host provider="OLLAMA" />)
    fireEvent.click(screen.getByRole('button', { name: 'New profile' }))
    const dialog = await screen.findByRole('dialog', { name: 'Create Connection Profile' })
    await waitFor(() => expect(within(dialog).getByLabelText(/^Provider/)).toHaveValue('OLLAMA'))

    clickBackdrop(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
