/**
 * #516 — the wardrobe item editor keeps what was typed when a stray click
 * lands on the backdrop. The editor is mounted only while open, so before the
 * `dirty` guard the draft was gone.
 */

import React, { useState } from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import { WardrobeItemEditor } from '@/components/wardrobe/wardrobe-item-editor'

jest.mock('@/components/markdown-editor/MarkdownLexicalEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

function Host() {
  const [open, setOpen] = useState(true)
  return open ? (
    <WardrobeItemEditor characterId="c1" containerLabel="Odile" onClose={() => setOpen(false)} onSave={() => {}} />
  ) : null
}

describe('wardrobe item editor: typed work survives a backdrop click (#516)', () => {
  beforeEach(() => {
    jest
      .spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
      .mockImplementation(() =>
        Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [], wardrobeItems: [] }) } as Response),
      )
  })
  afterEach(() => jest.restoreAllMocks())

  it('keeps the draft open after a mousedown on the overlay', async () => {
    renderWithQuery(<Host />)
    const dialog = screen.getByRole('dialog', { name: 'New Wardrobe Item' })
    fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: 'Oilskin coat' } })
    fireEvent.change(within(dialog).getByLabelText('Wardrobe item description'), {
      target: { value: 'Yellow, salt-stiff, buttons of horn.' },
    })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog', { name: 'New Wardrobe Item' })
    expect(within(still).getByLabelText(/^Title/)).toHaveValue('Oilskin coat')
    expect(within(still).getByLabelText('Wardrobe item description')).toHaveValue('Yellow, salt-stiff, buttons of horn.')
  })

  it('an untouched dialog still closes on the backdrop', async () => {
    renderWithQuery(<Host />)
    const dialog = screen.getByRole('dialog', { name: 'New Wardrobe Item' })
    // Let the candidate reads settle, so nothing they set reads as a change.
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    clickBackdrop(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
