/**
 * `describeStoredFileUses`, `withDissociate`
 * (`lib/library/stored-file-delete`).
 */

import { describeStoredFileUses, withDissociate } from '@/lib/library/stored-file-delete'
import type { StoredFileUses } from '@/lib/library/stored-file-delete'

const USES: StoredFileUses = {
  characters: [
    { id: 'c1', name: 'Mirabel', usage: 'default' },
    { id: 'c2', name: 'Thaddeus', usage: 'override' },
  ],
  messages: [
    { chatId: 'ch1', chatName: 'The Long Night', messageId: 'm1' },
    { chatId: 'ch1', chatName: 'The Long Night', messageId: 'm2' },
    { chatId: 'ch2', chatName: 'Tea at Four', messageId: 'm3' },
  ],
}

describe('describeStoredFileUses', () => {
  it('lists each use on its own line', () => {
    const text = describeStoredFileUses('tea.webp', USES)
    expect(text).toContain('“tea.webp” is still in use:')
    expect(text).toContain('• Mirabel’s portrait')
    expect(text).toContain('• Thaddeus’s avatar in a chat')
    expect(text).toContain('• attached to 2 messages in “The Long Night”')
    expect(text).toContain('• attached to a message in “Tea at Four”')
  })
})

describe('withDissociate', () => {
  it('adds the flag to any query', () => {
    expect(withDissociate('/api/v1/images/x')).toBe('/api/v1/images/x?dissociate=true')
    expect(withDissociate('/api/v1/files/x?action=delete')).toBe('/api/v1/files/x?action=delete&dissociate=true')
  })
})
