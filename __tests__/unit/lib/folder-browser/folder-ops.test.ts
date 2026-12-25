/**
 * What the delete-folder confirmation of a folder browser says.
 */

import { folderDeleteMessage, type ItemFolderWording } from '@/lib/folder-browser/folder-ops'

const wording: ItemFolderWording = {
  noun: 'item',
  rootPhrase: 'the top of the wardrobe',
  created: (name) => name,
  movedUp: (count) => count,
}

describe('folderDeleteMessage', () => {
  it('counts what moves up to the parent folder, named by its last segment', () => {
    expect(folderDeleteMessage(wording, 'Formal/Evening/Gala', 'Formal/Evening', 3)).toBe(
      'Send its 3 items up to "Evening"? Only the folder itself goes.',
    )
    expect(folderDeleteMessage(wording, 'Formal/Evening', 'Formal', 1)).toBe(
      'Send its 1 item up to "Formal"? Only the folder itself goes.',
    )
  })

  it('uses the root phrase at the top', () => {
    expect(folderDeleteMessage(wording, 'Formal', '', 2)).toBe(
      'Send its 2 items up to the top of the wardrobe? Only the folder itself goes.',
    )
  })

  it('asks simply about an empty folder', () => {
    expect(folderDeleteMessage(wording, 'Formal/Evening', 'Formal', 0)).toBe('Remove the folder "Evening"?')
  })

  it("defers to the browser's own wording", () => {
    const deleteMessage = jest.fn(() => 'Gone with it?')
    expect(folderDeleteMessage({ ...wording, deleteMessage }, 'Formal/Evening', 'Formal', 0)).toBe('Gone with it?')
    expect(deleteMessage).toHaveBeenCalledWith({ name: 'Evening', count: 0, parentLabel: '"Formal"' })
  })
})
