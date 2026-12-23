/**
 * The Settings wizard starts from the setup the instance already has, which
 * replaces its choices when it lands. Until then the first step offers
 * nothing to choose, or a provider ticked early was unticked again.
 */

import React from 'react'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { ProviderWizard } from '@/components/setup-wizard/ProviderWizard'
import { fetchProviders, loadExistingConfig } from '@/components/setup-wizard/wizard-api'

jest.mock('@/components/setup-wizard/wizard-api', () => ({
  fetchProviders: jest.fn(),
  loadExistingConfig: jest.fn(),
}))
jest.mock('@/components/setup-wizard/ProviderTile', () => ({ ProviderTile: () => null }))

const NOTHING_SET_UP = {
  apiKeys: [],
  connectionProfiles: [],
  embeddingProfiles: [],
  imageProfiles: [],
  chatSettings: {},
}

const tile = () => screen.queryByRole('button', { name: /^Widgetworks/ })
const next = () => screen.getByRole('button', { name: 'Next' })

let land: (config: typeof NOTHING_SET_UP) => void
let fail: (error: Error) => void

beforeEach(() => {
  jest.mocked(fetchProviders).mockResolvedValue([
    {
      id: 'WIDGETWORKS',
      displayName: 'Widgetworks',
      description: 'At your service',
      abbreviation: 'WID',
      capabilities: { chat: true, embeddings: false, imageGeneration: false, webSearch: false },
      configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
    },
  ])
  jest.mocked(loadExistingConfig).mockReset().mockReturnValue(
    new Promise((resolve, reject) => {
      land = resolve
      fail = reject
    }),
  )
})

async function open(mode: 'setup' | 'settings') {
  renderWithQuery(<ProviderWizard mode={mode} onComplete={jest.fn()} onCancel={jest.fn()} />)
  // The provider list has landed.
  await act(async () => {})
}

/** Tick the provider if it is offered, as a quick hand would. */
const tickIfOffered = () => {
  const offered = tile()
  if (offered) fireEvent.click(offered)
}

describe('ProviderWizard: the setup an instance already has', () => {
  it('never unticks a provider when it lands', async () => {
    await open('settings')
    tickIfOffered()
    const tickedEarly = tile()?.getAttribute('aria-pressed') === 'true'
    await act(async () => land(NOTHING_SET_UP))
    if (!tickedEarly) tickIfOffered()
    expect(tile()).toHaveAttribute('aria-pressed', 'true')
    expect(next()).toBeEnabled()
  })

  it('is waited for with the loading state, Back still at hand', async () => {
    await open('settings')
    expect(screen.getByText('Loading available providers...')).toBeInTheDocument()
    expect(tile()).toBeNull()
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled()
    await act(async () => land(NOTHING_SET_UP))
    expect(tile()).toBeInTheDocument()
  })

  it('leaves the wizard usable when it cannot be read', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {})
    await open('settings')
    await act(async () => fail(new Error('No answer')))
    expect(quiet).toHaveBeenCalled()
    quiet.mockRestore()
    tickIfOffered()
    expect(next()).toBeEnabled()
  })

  it('is not asked for in first run', async () => {
    await open('setup')
    expect(loadExistingConfig).not.toHaveBeenCalled()
    tickIfOffered()
    expect(next()).toBeEnabled()
  })
})
