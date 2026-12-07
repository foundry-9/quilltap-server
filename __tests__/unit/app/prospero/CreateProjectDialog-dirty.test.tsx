/**
 * #516 — Create Project keeps what was typed when a stray click lands on the
 * backdrop. Its fields are uncontrolled and BaseModal renders nothing while
 * closed, so before the `dirty` guard the draft was gone.
 */

import React, { useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import { CreateProjectDialog } from '@/app/prospero/components/CreateProjectDialog'

function Host() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        New project
      </button>
      <CreateProjectDialog open={open} onClose={() => setOpen(false)} onSubmit={() => {}} />
    </>
  )
}

describe('Create Project: typed work survives a backdrop click (#516)', () => {
  it('keeps the draft open after a mousedown on the overlay', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    const dialog = screen.getByRole('dialog', { name: 'Create Project' })
    const name = within(dialog).getByLabelText('Name')
    fireEvent.input(name, { target: { value: 'Harbour almanac' } })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog', { name: 'Create Project' })
    expect(within(still).getByLabelText('Name')).toHaveValue('Harbour almanac')
  })

  it('an untouched dialog still closes on the backdrop, and the flag resets per opening', async () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    clickBackdrop(screen.getByRole('dialog', { name: 'Create Project' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // Typed, discarded with Cancel, reopened: a fresh opening is clean again.
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    const dialog = screen.getByRole('dialog', { name: 'Create Project' })
    fireEvent.input(within(dialog).getByLabelText('Name'), { target: { value: 'Draft' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    clickBackdrop(screen.getByRole('dialog', { name: 'Create Project' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
