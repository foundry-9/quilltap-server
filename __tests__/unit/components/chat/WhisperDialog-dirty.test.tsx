/**
 * #516 — the whisper dialog keeps what was typed when a stray click lands on
 * the backdrop. The Salon mounts it only while open, so before the `dirty`
 * guard the draft was gone.
 */

import React, { useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import { WhisperDialog } from '@/components/chat/WhisperDialog'

function Host() {
  const [open, setOpen] = useState(true)
  return open ? (
    <WhisperDialog
      isOpen
      targetName="Mireille"
      targetParticipantId="p1"
      chatId="chat-1"
      onClose={() => setOpen(false)}
      onSent={() => {}}
    />
  ) : null
}

describe('whisper dialog: typed work survives a backdrop click (#516)', () => {
  it('keeps the draft open after a mousedown on the overlay', () => {
    render(<Host />)
    const dialog = screen.getByRole('dialog', { name: 'Whisper to Mireille' })
    fireEvent.change(within(dialog).getByLabelText('Whisper to Mireille'), {
      target: { value: 'Meet me by the clock at noon.' },
    })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog', { name: 'Whisper to Mireille' })
    expect(within(still).getByLabelText('Whisper to Mireille')).toHaveValue('Meet me by the clock at noon.')
  })

  it('an untouched dialog still closes on the backdrop', async () => {
    render(<Host />)
    clickBackdrop(screen.getByRole('dialog', { name: 'Whisper to Mireille' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
