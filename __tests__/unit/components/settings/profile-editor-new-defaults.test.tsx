/**
 * The connection editor for a new profile:
 *
 * - #625: the Model field starts empty — no stray `gpt-3.5-turbo` for every
 *   provider — and Create Profile waits for a model.
 * - #621: the "Non-image attachments" line names only the provider's
 *   non-image types; whether a profile sends images is its own checkbox.
 */

import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { ConnectionProfileEditor } from '@/components/profiles/ConnectionProfileEditor'
import { initialFormState, type ProviderConfig } from '@/components/settings/connection-profiles/types'

jest.mock('@/lib/fetch-helpers', () => ({ fetchJson: jest.fn() }))
jest.mock('@/components/tags/tag-editor', () => ({ TagEditor: () => null }))

const IMAGES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']

const PROVIDERS: ProviderConfig[] = [
  {
    name: 'OPENAI',
    displayName: 'OpenAI',
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
    capabilities: { chat: true, toolUse: true },
    attachmentSupport: { supportsAttachments: true, supportedMimeTypes: IMAGES },
  },
  {
    name: 'ANTHROPIC',
    displayName: 'Anthropic',
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
    capabilities: { chat: true, toolUse: true },
    attachmentSupport: { supportsAttachments: true, supportedMimeTypes: [...IMAGES, 'application/pdf', 'text/plain'] },
  },
] as unknown as ProviderConfig[]

function Harness() {
  return (
    <ConnectionProfileEditor
      profile={null}
      providers={PROVIDERS}
      apiKeys={[]}
      profiles={[]}
      onClose={() => {}}
      onSaved={() => {}}
    />
  )
}

describe('a new connection profile', () => {
  beforeEach(() => {
    ;(global.fetch as jest.Mock).mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [], modelsWithInfo: [] }),
    }))
  })

  it('starts with no model, and cannot be created until one is given (#625)', async () => {
    expect(initialFormState.modelName).toBe('')
    renderWithQuery(<Harness />)

    expect(screen.getByLabelText('Model *')).toHaveValue('')
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Mine' } })
    expect(screen.getByRole('button', { name: 'Create Profile' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Model *'), { target: { value: 'gpt-5' } })
    expect(screen.getByRole('button', { name: 'Create Profile' })).toBeEnabled()
  })

  it('lists only non-image types on the "Non-image attachments" line (#621)', async () => {
    const user = userEvent.setup()
    renderWithQuery(<Harness />)

    await user.selectOptions(screen.getByLabelText('Provider *'), 'OPENAI')
    expect(screen.getByText(/^Non-image attachments:/)).toHaveTextContent('Non-image attachments: None')

    await user.selectOptions(screen.getByLabelText('Provider *'), 'ANTHROPIC')
    const line = screen.getByText(/^Non-image attachments:/)
    expect(line).toHaveTextContent('Non-image attachments: PDF documents, Text files (TXT)')
    expect(line).not.toHaveTextContent('Images')
  })
})
