/**
 * #516 — the character system-prompt editor keeps what was typed when a stray
 * click lands on the backdrop. Its close handler resets the form to a blank
 * prompt, so before the `dirty` guard the draft was gone.
 */

import React from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import { SystemPromptsEditor } from '@/components/characters/system-prompts-editor'

jest.mock('@/components/markdown-editor/MarkdownLexicalEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

jest.mock('@/components/characters/system-prompts-editor/PreviewModal', () => ({
  PreviewModal: () => null,
}))

function stubPrompts() {
  return jest
    .spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
    .mockImplementation(() =>
      Promise.resolve({ ok: true, status: 200, json: async () => ({ prompts: [] }) } as Response),
    )
}

describe('character system-prompt editor: typed work survives a backdrop click (#516)', () => {
  afterEach(() => jest.restoreAllMocks())

  async function openCreate() {
    stubPrompts()
    renderWithQuery(<SystemPromptsEditor characterId="c1" characterName="Odile" />)
    fireEvent.click(await screen.findByRole('button', { name: '+ Add Prompt' }))
    return screen.findByRole('dialog', { name: 'Create Prompt' })
  }

  it('keeps the draft open after a mousedown on the overlay', async () => {
    const dialog = await openCreate()
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Lighthouse keeper' } })
    fireEvent.change(within(dialog).getByLabelText('System prompt content'), {
      target: { value: 'You keep the light on the rocks.' },
    })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog', { name: 'Create Prompt' })
    expect(within(still).getByLabelText(/^Name/)).toHaveValue('Lighthouse keeper')
    expect(within(still).getByLabelText('System prompt content')).toHaveValue('You keep the light on the rocks.')
  })

  it('an untouched dialog still closes on the backdrop', async () => {
    const dialog = await openCreate()
    clickBackdrop(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
