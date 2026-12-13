/**
 * The client half of the delete door (refactor 4.17 spec 7 §5.8):
 * `deleteStoredFileRequest` sends a delete; a refusal for the file's uses
 * (`FILE_HAS_ASSOCIATIONS`) becomes a destructive confirmation listing them,
 * and a yes sends it again with `dissociate=true`.
 */

import {
  deleteStoredFileRequest,
  describeStoredFileUses,
  onlyInChat,
  withDissociate,
  type StoredFileUses,
} from '@/components/library/stored-file-delete'
import { showConfirmation } from '@/lib/alert'

jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn(async () => true) }))

const confirm = showConfirmation as jest.MockedFunction<typeof showConfirmation>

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

function refusal(uses: StoredFileUses) {
  return {
    ok: false,
    status: 400,
    statusText: 'Bad Request',
    json: async () => ({ error: 'File is linked to other items', details: { code: 'FILE_HAS_ASSOCIATIONS', associations: uses } }),
  } as Response
}
const OK = { ok: true, status: 200, statusText: 'OK', json: async () => ({ success: true }) } as Response

let fetchMock: jest.Mock

beforeEach(() => {
  jest.clearAllMocks()
  confirm.mockImplementation(async () => true)
  fetchMock = jest.fn()
  global.fetch = fetchMock as unknown as typeof fetch
})

const urls = () => fetchMock.mock.calls.map(([u]) => String(u))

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

describe('deleteStoredFileRequest', () => {
  it('deletes a file nothing uses without a second question', async () => {
    fetchMock.mockResolvedValueOnce(OK)
    await expect(deleteStoredFileRequest('/api/v1/images/x', 'tea.webp')).resolves.toBe('deleted')
    expect(confirm).not.toHaveBeenCalled()
    expect(urls()).toEqual(['/api/v1/images/x'])
  })

  it('lists the uses and, on a yes, sends the delete again with dissociate=true', async () => {
    fetchMock.mockResolvedValueOnce(refusal(USES)).mockResolvedValueOnce(OK)
    await expect(deleteStoredFileRequest('/api/v1/images/x', 'tea.webp')).resolves.toBe('deleted')
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Delete file', tone: 'danger', body: expect.stringContaining('Mirabel’s portrait') }),
    )
    expect(urls()).toEqual(['/api/v1/images/x', '/api/v1/images/x?dissociate=true'])
  })

  it('keeps the file on a no', async () => {
    confirm.mockImplementation(async () => false)
    fetchMock.mockResolvedValueOnce(refusal(USES))
    await expect(deleteStoredFileRequest('/api/v1/images/x', 'tea.webp')).resolves.toBe('kept')
    expect(urls()).toEqual(['/api/v1/images/x'])
  })

  it("skips the second question when every use is one the caller's own question covered", async () => {
    const inOneChat: StoredFileUses = { characters: [], messages: [USES.messages[0]] }
    fetchMock.mockResolvedValueOnce(refusal(inOneChat)).mockResolvedValueOnce(OK)
    await expect(
      deleteStoredFileRequest('/api/v1/chat-files/x', 'tea.webp', { expectedUses: onlyInChat('ch1') }),
    ).resolves.toBe('deleted')
    expect(confirm).not.toHaveBeenCalled()
    expect(urls()).toEqual(['/api/v1/chat-files/x', '/api/v1/chat-files/x?dissociate=true'])
  })

  it('asks when a use lies outside that chat', async () => {
    fetchMock.mockResolvedValueOnce(refusal(USES)).mockResolvedValueOnce(OK)
    await deleteStoredFileRequest('/api/v1/chat-files/x', 'tea.webp', { expectedUses: onlyInChat('ch1') })
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('throws any other failure', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 409, statusText: 'Conflict', json: async () => ({ error: 'Store disabled' }) } as Response)
    await expect(deleteStoredFileRequest('/api/v1/images/x', 'tea.webp')).rejects.toThrow()
    expect(confirm).not.toHaveBeenCalled()
  })
})
