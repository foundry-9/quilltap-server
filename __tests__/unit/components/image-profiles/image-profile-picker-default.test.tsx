/**
 * The image profile picker's preselection (`preselectDefault`): it selects
 * the default profile once the list loads, but only a usable one — a profile
 * with a key, or one whose provider needs none (profile-kernel spec §5.8,
 * §5.9). For a provider that needs a key, and for one the provider list does
 * not know, that is "the list shows a key for it", as before.
 */

import React from 'react'
import { waitFor } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { ImageProfilePicker } from '@/components/image-profiles/ImageProfilePicker'

const PROVIDERS = [
  { name: 'ACME_PAINT', displayName: 'Acme Paint', abbreviation: 'ACM', kinds: ['image'], configRequirements: { requiresApiKey: true } },
  { name: 'EASEL', displayName: 'Easel', abbreviation: 'EAS', kinds: ['image'], configRequirements: { requiresApiKey: false } },
]

type Row = { id: string; name: string; provider: string; modelName: string; isDefault: boolean; apiKeyId?: string; apiKey?: unknown }

const row = (id: string, provider: string, isDefault: boolean, key: 'none' | 'gone' | 'present'): Row => ({
  id, name: `Profile ${id}`, provider, modelName: 'paint-1', isDefault,
  ...(key === 'none' ? {} : { apiKeyId: `key-${id}` }),
  apiKey: key === 'present' ? { id: `key-${id}`, label: 'Key', provider, isActive: true } : null,
})

function serve(profiles: Row[]) {
  ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => (String(url).includes('/api/v1/providers') ? { providers: PROVIDERS } : { profiles }),
  }))
}

async function preselected(profiles: Row[]): Promise<jest.Mock> {
  serve(profiles)
  const onChange = jest.fn()
  renderWithQuery(<ImageProfilePicker value={null} onChange={onChange} preselectDefault />)
  await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('/api/v1/providers'), expect.anything()), { timeout: 4000 })
  // Let both reads settle before judging what was (not) chosen.
  await new Promise((resolve) => setTimeout(resolve, 50))
  return onChange
}

beforeEach(() => {
  jest.resetAllMocks()
})

describe('ImageProfilePicker preselection', () => {
  it('selects a default with a key', async () => {
    const onChange = await preselected([row('a', 'ACME_PAINT', false, 'present'), row('b', 'ACME_PAINT', true, 'present')])
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('b'), { timeout: 4000 })
  })

  it('does not select a default without a key whose provider needs one', async () => {
    const onChange = await preselected([row('a', 'ACME_PAINT', true, 'none')])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not select a default whose key row is gone', async () => {
    const onChange = await preselected([row('a', 'ACME_PAINT', true, 'gone')])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('selects a default with a key whose provider the list does not know', async () => {
    const onChange = await preselected([row('a', 'GONE_PAINT', true, 'present')])
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('a'), { timeout: 4000 })
  })

  it('does not select a default without a key whose provider the list does not know', async () => {
    const onChange = await preselected([row('a', 'GONE_PAINT', true, 'none')])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('selects a default without a key whose provider needs none', async () => {
    const onChange = await preselected([row('a', 'EASEL', true, 'none')])
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('a'), { timeout: 4000 })
  })
})
