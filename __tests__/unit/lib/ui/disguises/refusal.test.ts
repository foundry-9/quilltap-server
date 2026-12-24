/**
 * `deleteDisguiseMessage` (`lib/ui/disguises/refusal`).
 */

import { deleteDisguiseMessage } from '@/lib/ui/disguises/refusal'

describe('deleteDisguiseMessage', () => {
  it('words the confirmation by the letters waiting', () => {
    expect(deleteDisguiseMessage('Orlov', 0)).toMatch(/No letters are waiting/)
    expect(deleteDisguiseMessage('Orlov', 1)).toMatch(/One letter is waiting for it/)
    expect(deleteDisguiseMessage('Orlov', 3)).toMatch(/3 letters are waiting for it, and will be destroyed unread/)
    expect(deleteDisguiseMessage('Orlov', null)).toMatch(/Any letters waiting/)
  })
})
