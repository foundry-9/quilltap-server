/**
 * #516 — the subprompt editor keeps what was typed when a stray click lands on
 * the backdrop. The form is unmounted on close, so before the `dirty` guard
 * the draft was gone.
 */

import React, { useState } from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import { SubpromptEditorModal } from '@/components/subprompts/SubpromptEditorModal'

jest.mock('@/components/markdown-editor/MarkdownLexicalEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

function Host() {
  const [open, setOpen] = useState(true)
  return <SubpromptEditorModal isOpen={open} characterId="c1" characterName="Odile" onClose={() => setOpen(false)} />
}

describe('subprompt editor: typed work survives a backdrop click (#516)', () => {
  it('keeps the draft open after a mousedown on the overlay', () => {
    renderWithQuery(<Host />)
    const dialog = screen.getByRole('dialog', { name: /New Subprompt/ })
    fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: 'Speak in riddles' } })
    fireEvent.change(within(dialog).getByLabelText('Subprompt instruction'), {
      target: { value: 'Answer every question with a riddle.' },
    })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog', { name: /New Subprompt/ })
    expect(within(still).getByLabelText(/^Title/)).toHaveValue('Speak in riddles')
    expect(within(still).getByLabelText('Subprompt instruction')).toHaveValue('Answer every question with a riddle.')
  })

  it('an untouched dialog still closes on the backdrop', async () => {
    renderWithQuery(<Host />)
    clickBackdrop(screen.getByRole('dialog', { name: /New Subprompt/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
