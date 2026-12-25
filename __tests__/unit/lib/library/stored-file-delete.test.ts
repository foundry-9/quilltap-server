/**
 * `describeStoredFileUses`, `withDissociate`, `requestStoredFolderDelete`
 * (`lib/library/stored-file-delete`).
 */

import { describeStoredFileUses, requestStoredFolderDelete, withDissociate } from '@/lib/library/stored-file-delete'
import { ApiFetchError } from '@/lib/query/fetcher'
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

describe('requestStoredFolderDelete', () => {
  const inUse = () =>
    new ApiFetchError('In use', 400, { details: { code: 'FILE_HAS_ASSOCIATIONS', associations: USES } })

  it('asks nothing more when nothing inside is in use', async () => {
    const confirm = jest.fn(async () => true)
    const send = jest.fn(async () => ({}))
    await expect(requestStoredFolderDelete(confirm, send, 'Trip')).resolves.toBe('deleted')
    expect(send.mock.calls).toEqual([[{ dissociate: false }]])
    expect(confirm).not.toHaveBeenCalled()
  })

  it('lists the uses, and sends it again with dissociate on a yes', async () => {
    const confirm = jest.fn(async (_ask: { body: string }) => true)
    const send = jest.fn(async (_opts: { dissociate: boolean }) => ({})).mockRejectedValueOnce(inUse())
    await expect(requestStoredFolderDelete(confirm, send, 'Trip')).resolves.toBe('deleted')
    expect(confirm.mock.calls[0][0].body).toContain('Files in the folder “Trip” are still in use:')
    expect(confirm.mock.calls[0][0].body).toContain('• Mirabel’s portrait')
    expect(send.mock.calls).toEqual([[{ dissociate: false }], [{ dissociate: true }]])
  })

  it('keeps the folder on a no', async () => {
    const send = jest.fn(async () => ({})).mockRejectedValueOnce(inUse())
    await expect(requestStoredFolderDelete(async () => false, send, 'Trip')).resolves.toBe('kept')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('throws any other failure', async () => {
    const confirm = jest.fn(async () => true)
    const send = async () => { throw new ApiFetchError('Busy', 409, {}) }
    await expect(requestStoredFolderDelete(confirm, send, 'Trip')).rejects.toMatchObject({ status: 409 })
    expect(confirm).not.toHaveBeenCalled()
  })
})
