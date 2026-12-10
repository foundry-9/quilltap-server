/**
 * Unit tests for DeleteConfirmPopover component
 */

import { describe, it, expect } from '@jest/globals'
import { render, screen, fireEvent } from '@testing-library/react'
import React from 'react'
import DeleteConfirmPopover from '@/components/ui/DeleteConfirmPopover'

describe('DeleteConfirmPopover', () => {
  it('renders nothing when closed', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()

    const { container } = render(
      <DeleteConfirmPopover
        isOpen={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
      />
    )

    expect(container.firstChild).toBeNull()
  })

  it('renders popover when open', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()

    render(
      <DeleteConfirmPopover
        isOpen={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
      />
    )

    expect(screen.getByText('Delete this item?')).toBeInTheDocument()
  })

  it('displays custom message', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()
    const customMessage = 'Are you sure you want to delete this chat?'

    render(
      <DeleteConfirmPopover
        isOpen={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
        message={customMessage}
      />
    )

    expect(screen.getByText(customMessage)).toBeInTheDocument()
  })

  it('calls onCancel when cancel button is clicked', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()

    render(
      <DeleteConfirmPopover
        isOpen={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
      />
    )

    const cancelButton = screen.getByRole('button', { name: /cancel/i })
    fireEvent.click(cancelButton)

    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('calls onConfirm when delete button is clicked', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()

    render(
      <DeleteConfirmPopover
        isOpen={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
      />
    )

    const deleteButton = screen.getByRole('button', { name: 'Delete item' })
    fireEvent.click(deleteButton)

    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('disables buttons when isDeleting is true', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()

    render(
      <DeleteConfirmPopover
        isOpen={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
        isDeleting={true}
      />
    )

    const cancelButton = screen.getByRole('button', { name: /cancel/i })
    const deleteButton = screen.getByRole('button', { name: /deleting/i })

    expect(cancelButton).toBeDisabled()
    expect(deleteButton).toBeDisabled()
  })

  it('shows loading state when deleting', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()

    render(
      <DeleteConfirmPopover
        isOpen={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
        isDeleting={true}
      />
    )

    expect(screen.getByText('Deleting...')).toBeInTheDocument()
  })

  it('applies qt-popover class', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()

    const { container } = render(
      <DeleteConfirmPopover
        isOpen={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
      />
    )

    const popover = container.querySelector('.qt-popover')
    expect(popover).toBeInTheDocument()
  })

  it('positions popover absolutely', () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()

    const { container } = render(
      <DeleteConfirmPopover
        isOpen={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel="Delete item"
      />
    )

    const wrapper = container.querySelector('.absolute')
    expect(wrapper).toBeInTheDocument()
    expect(wrapper).toHaveClass('absolute', 'top-0', 'left-0', 'z-50')
  })

  it('is a labelled alert dialog that focuses Cancel and closes on Escape (#277)', () => {
    const onCancel = jest.fn()
    render(
      <DeleteConfirmPopover isOpen onCancel={onCancel} onConfirm={jest.fn()} confirmLabel="Delete tag" message="Delete tag?" />
    )
    const dialog = screen.getByRole('alertdialog', { name: 'Delete tag?' })
    expect(dialog).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('returns focus to the opener when it closes (#277)', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const { rerender } = render(
      <DeleteConfirmPopover isOpen onCancel={jest.fn()} onConfirm={jest.fn()}
        confirmLabel="Delete item" />
    )
    expect(opener).not.toHaveFocus()
    rerender(<DeleteConfirmPopover isOpen={false} onCancel={jest.fn()} onConfirm={jest.fn()}
        confirmLabel="Delete item" />)
    expect(opener).toHaveFocus()
    opener.remove()
  })

  it('names its red button with the given verb', () => {
    render(
      <DeleteConfirmPopover isOpen onCancel={jest.fn()} onConfirm={jest.fn()} confirmLabel="Delete profile" />
    )
    const verb = screen.getByRole('button', { name: 'Delete profile' })
    expect(verb).toHaveClass('qt-button-destructive')
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('hangs from the end of its parent when asked', () => {
    const { container } = render(
      <DeleteConfirmPopover isOpen onCancel={jest.fn()} onConfirm={jest.fn()} confirmLabel="Delete item" align="end" />
    )
    expect(container.firstChild).toHaveClass('absolute', 'right-0', 'top-full', 'z-50')
  })
})
