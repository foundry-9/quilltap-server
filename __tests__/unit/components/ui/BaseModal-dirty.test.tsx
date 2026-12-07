/**
 * BaseModal's `dirty` guard (#516; refactor 4.17 dialogs spec §5.3): while a
 * dialog holds typed work, a backdrop click is ignored, and Escape and the
 * header close button ask "Discard changes" / "Keep editing" first. `busy`
 * wins; without `dirty` the dialog closes as it always has.
 */

import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BaseModal } from '@/components/ui/BaseModal'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'

function Draft({ onClose, dirty = true, busy = false }: { onClose: () => void; dirty?: boolean; busy?: boolean }) {
  return (
    <BaseModal isOpen onClose={onClose} title="Edit scene" showCloseButton dirty={dirty} busy={busy}>
      <input aria-label="Scene" defaultValue="Rain on the quay" />
    </BaseModal>
  )
}

async function findDiscardConfirm() {
  return screen.findByRole('alertdialog', {}, { timeout: 4000 })
}

describe('BaseModal dirty', () => {
  it('ignores a backdrop mousedown while dirty', () => {
    const onClose = jest.fn()
    render(<Draft onClose={onClose} />)
    clickBackdrop(screen.getByRole('dialog', { name: 'Edit scene' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Edit scene' })).toBeInTheDocument()
  })

  it.each([
    ['Escape', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
    ['the close button', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
  ])('%s asks "Discard changes" with Cancel labelled "Keep editing"', async (_label, gesture) => {
    const onClose = jest.fn()
    render(<Draft onClose={onClose} />)
    act(() => gesture())

    const confirm = await findDiscardConfirm()
    expect(within(confirm).getByRole('button', { name: 'Discard changes' })).toHaveClass('qt-button-destructive')
    await waitFor(() => expect(within(confirm).getByRole('button', { name: 'Keep editing' })).toHaveFocus(), { timeout: 4000 })
    expect(onClose).not.toHaveBeenCalled()

    // Answer it, so the confirmation's own root is gone before the next test.
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
  })

  it('Keep editing leaves the dialog open with focus inside it', async () => {
    const onClose = jest.fn()
    render(<Draft onClose={onClose} />)
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    const confirm = await findDiscardConfirm()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep editing' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
    const dialog = screen.getByRole('dialog', { name: 'Edit scene' })
    expect(within(dialog).getByLabelText('Scene')).toHaveValue('Rain on the quay')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true), { timeout: 4000 })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Discard changes calls onClose', async () => {
    const onClose = jest.fn()
    render(<Draft onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    const confirm = await findDiscardConfirm()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 4000 })
  })

  it('a second Escape while the question is open answers the question, not the dialog', async () => {
    const onClose = jest.fn()
    render(<Draft onClose={onClose} />)
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    await findDiscardConfirm()
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Edit scene' })).toBeInTheDocument()
  })

  it('busy wins: nothing closes and nothing asks', () => {
    const onClose = jest.fn()
    render(<Draft onClose={onClose} busy />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    clickBackdrop(screen.getByRole('dialog', { name: 'Edit scene' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('not dirty: the backdrop, Escape and the close button close as today', () => {
    const onClose = jest.fn()
    render(<Draft onClose={onClose} dirty={false} />)
    clickBackdrop(screen.getByRole('dialog', { name: 'Edit scene' }))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(3)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})
