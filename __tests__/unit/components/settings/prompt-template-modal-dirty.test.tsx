/**
 * #516 — the settings prompt-template dialog keeps what was typed when a stray
 * click lands on the backdrop. Its close handler resets the form, so before
 * the `dirty` guard the draft was gone.
 */

import React from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import PromptsTab from '@/components/settings/prompts'

jest.mock('@/components/markdown-editor/MarkdownLexicalEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

jest.mock('@/components/settings/prompts/PreviewModal', () => ({
  PreviewModal: () => null,
}))

function stubTemplates() {
  return jest
    .spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
    .mockImplementation(() =>
      Promise.resolve({ ok: true, status: 200, json: async () => ({ templates: [] }) } as Response),
    )
}

describe('settings prompt-template dialog: typed work survives a backdrop click (#516)', () => {
  afterEach(() => jest.restoreAllMocks())

  async function openCreate() {
    stubTemplates()
    renderWithQuery(<PromptsTab />)
    const createButtons = await screen.findAllByRole('button', { name: 'Create Prompt' })
    fireEvent.click(createButtons[0])
    return screen.findByRole('dialog', { name: 'Create Prompt' })
  }

  it('keeps the draft open after a mousedown on the overlay', async () => {
    const dialog = await openCreate()
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Harbour pilot' } })
    fireEvent.change(within(dialog).getByLabelText('Prompt content'), { target: { value: 'Steer by the bell buoys.' } })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog', { name: 'Create Prompt' })
    expect(within(still).getByLabelText(/^Name/)).toHaveValue('Harbour pilot')
    expect(within(still).getByLabelText('Prompt content')).toHaveValue('Steer by the bell buoys.')
  })

  it('an untouched dialog still closes on the backdrop', async () => {
    const dialog = await openCreate()
    clickBackdrop(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
