/**
 * #241: a delete whose cascade preview failed must not take the character's
 * chats and images with it — the user was never shown them or offered a choice.
 *
 * S13.P3: the cascade boxes start unticked, and the red button names what the
 * click takes ("Delete character, 1 chat and 2 images"), Cancel focused.
 */

import React from 'react'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../helpers/renderWithQuery'
import { CharacterDeleteDialog } from '@/components/character-delete-dialog'

const preview = {
  characterId: 'c1',
  characterName: 'Ada',
  exclusiveChats: [{ id: 'ch1', title: 'Tea', messageCount: 3, lastMessageAt: null }],
  exclusiveCharacterImageCount: 2,
  exclusiveChatImageCount: 0,
  totalExclusiveImageCount: 2,
  memoryCount: 0,
}

function answer(body: unknown, status = 200) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: status < 400,
    status,
    statusText: '',
    json: async () => body,
  }) as unknown as typeof fetch
}

function renderDialog(onConfirm: jest.Mock) {
  return renderWithQuery(
    <CharacterDeleteDialog characterId="c1" characterName="Ada" onClose={jest.fn()} onConfirm={onConfirm} />,
  )
}

describe('CharacterDeleteDialog', () => {
  it('cascades nothing when the preview failed', async () => {
    answer({ error: 'boom' }, 500)
    const onConfirm = jest.fn()
    renderDialog(onConfirm)
    await screen.findByText('Failed to load preview')
    fireEvent.click(screen.getByRole('button', { name: 'Delete character' }))
    expect(onConfirm).toHaveBeenCalledWith({ cascadeChats: false, cascadeImages: false })
  })

  it('starts with both boxes unticked and takes the character alone', async () => {
    answer(preview)
    const onConfirm = jest.fn()
    renderDialog(onConfirm)
    const dialog = await screen.findByRole('alertdialog')
    const chats = await within(dialog).findByLabelText('Delete exclusive chats', {}, { timeout: 4000 })
    expect(chats).not.toBeChecked()
    expect(within(dialog).getByLabelText('Delete exclusive images')).not.toBeChecked()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete character' }))
    expect(onConfirm).toHaveBeenCalledWith({ cascadeChats: false, cascadeImages: false })
  })

  it('names what each ticked box adds on the red button', async () => {
    answer({ ...preview, exclusiveChats: [...preview.exclusiveChats, { id: 'ch2', title: 'Cake', messageCount: 1, lastMessageAt: null }] })
    renderDialog(jest.fn())
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(await within(dialog).findByLabelText('Delete exclusive chats', {}, { timeout: 4000 }))
    expect(within(dialog).getByRole('button', { name: 'Delete character and 2 chats' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByLabelText('Delete exclusive images'))
    expect(within(dialog).getByRole('button', { name: 'Delete character, 2 chats and 2 images' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByLabelText('Delete exclusive chats'))
    expect(within(dialog).getByRole('button', { name: 'Delete character and 2 images' })).toBeInTheDocument()
  })

  it('counts one chat and one image in the singular', async () => {
    answer({ ...preview, exclusiveCharacterImageCount: 1, totalExclusiveImageCount: 1 })
    renderDialog(jest.fn())
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(await within(dialog).findByLabelText('Delete exclusive chats', {}, { timeout: 4000 }))
    fireEvent.click(within(dialog).getByLabelText('Delete exclusive images'))
    expect(within(dialog).getByRole('button', { name: 'Delete character, 1 chat and 1 image' })).toBeInTheDocument()
  })

  it('cascades what the user ticked', async () => {
    answer(preview)
    const onConfirm = jest.fn()
    renderDialog(onConfirm)
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(await within(dialog).findByLabelText('Delete exclusive chats', {}, { timeout: 4000 }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete character and 1 chat' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ cascadeChats: true, cascadeImages: false }))
  })

  it('focuses Cancel', async () => {
    answer(preview)
    renderDialog(jest.fn())
    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus(), { timeout: 4000 })
  })

  // #271: a second click while the delete runs must not send a second DELETE.
  it('sends the delete once and holds the buttons while it runs', async () => {
    answer(preview)
    let finish!: () => void
    const onConfirm = jest.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    renderDialog(onConfirm)
    await screen.findByText('Delete exclusive chats')
    const del = screen.getByRole('button', { name: 'Delete character' })
    fireEvent.click(del)
    fireEvent.click(del)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(del).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()

    finish()
    // A failed delete leaves the dialog open; the buttons come back.
    await waitFor(() => expect(del).not.toBeDisabled())
  })
})
