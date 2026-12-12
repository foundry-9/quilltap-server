/**
 * #516 — Create NPC keeps what was typed when a stray click lands on the
 * backdrop. An effect clears every field on close, so before the `dirty`
 * guard the draft was gone.
 */

import React, { useState } from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import CreateNPCDialog from '@/components/chat/CreateNPCDialog'

jest.mock('@/components/markdown-editor/MarkdownLexicalEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

jest.mock('@/lib/toast', () => ({
  showErrorToast: jest.fn(),
  showSuccessToast: jest.fn(),
}))

const PROFILE = { id: 'profile-1', name: 'GPT', provider: 'openai', modelName: 'gpt-4' }

function Host() {
  const [open, setOpen] = useState(true)
  return <CreateNPCDialog isOpen={open} onClose={() => setOpen(false)} chatId="chat-1" onNPCCreated={() => {}} />
}

describe('Create NPC: typed work survives a backdrop click (#516)', () => {
  beforeEach(() => {
    jest
      .spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
      .mockImplementation(() =>
        Promise.resolve({ ok: true, status: 200, json: async () => ({ profiles: [PROFILE] }) } as Response),
      )
  })
  afterEach(() => jest.restoreAllMocks())

  it('keeps the draft open after a mousedown on the overlay', async () => {
    renderWithQuery(<Host />)
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByRole('option', { name: /GPT/ }, { timeout: 4000 })
    fireEvent.change(within(dialog).getByLabelText(/^Name/i), { target: { value: 'Ferryman' } })
    fireEvent.change(within(dialog).getByLabelText('NPC description'), { target: { value: 'Silent, takes coins.' } })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog')
    expect(within(still).getByLabelText(/^Name/i)).toHaveValue('Ferryman')
    expect(within(still).getByLabelText('NPC description')).toHaveValue('Silent, takes coins.')
  })

  it('an untouched dialog still closes on the backdrop', async () => {
    renderWithQuery(<Host />)
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByRole('option', { name: /GPT/ }, { timeout: 4000 })
    clickBackdrop(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
