/**
 * @jest-environment jsdom
 */

/**
 * Opening a document inside a chat: the request, then the workspace tab, then
 * the event a mounted Salon listens for; nothing when the open is refused.
 */

import { openDocumentInChat } from '@/lib/ui/document-mode/open-in-chat'

const realFetch = global.fetch
let fetchMock: jest.Mock
const heard: unknown[] = []
const listen = (e: Event) => heard.push((e as CustomEvent).detail)

beforeEach(() => {
  heard.length = 0
  fetchMock = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ document: { id: 'doc-9', displayTitle: 'Harbour notes' } }),
  }))
  global.fetch = fetchMock as unknown as typeof fetch
  window.addEventListener('qtap-document-opened', listen)
})

afterEach(() => window.removeEventListener('qtap-document-opened', listen))

afterAll(() => {
  global.fetch = realFetch
})

const body = () => JSON.parse(fetchMock.mock.calls[0][1].body)

describe('openDocumentInChat', () => {
  it('opens split by default, then the tab, then tells the Salon', async () => {
    const openTab = jest.fn(() => 'tab')
    await openDocumentInChat('c-1', { filePath: 'Lore/Harbour.md', scope: 'general' }, { openTab, parentTabId: 'salon-1' })

    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/chats/c-1?action=open-document')
    expect(fetchMock.mock.calls[0][1].method).toBe('POST')
    expect(body()).toEqual({ filePath: 'Lore/Harbour.md', scope: 'general', mode: 'split' })
    expect(openTab).toHaveBeenCalledWith(
      'document',
      { chatId: 'c-1', chatDocumentId: 'doc-9', displayTitle: 'Harbour notes' },
      { focus: true, parentTabId: 'salon-1' },
    )
    expect(heard).toEqual([{ chatId: 'c-1', chatDocumentId: 'doc-9', mode: 'split' }])
  })

  it('sends the store and the mode asked for, and works with no workspace', async () => {
    await openDocumentInChat('c-1', { filePath: 'a.md', scope: 'document_store', mountPoint: 'm-1', mode: 'focus' })
    expect(body()).toEqual({ filePath: 'a.md', scope: 'document_store', mountPoint: 'm-1', mode: 'focus' })
    expect(heard).toHaveLength(1)
  })

  it('rejects, and opens nothing, when the server refuses', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found', json: async () => ({ error: 'No such file' }) })
    const openTab = jest.fn(() => 'tab')
    await expect(openDocumentInChat('c-1', { filePath: 'a.md', scope: 'project' }, { openTab })).rejects.toMatchObject({
      status: 404,
      info: { error: 'No such file' },
    })
    expect(openTab).not.toHaveBeenCalled()
    expect(heard).toEqual([])
  })
})
