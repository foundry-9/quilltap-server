/**
 * A chat's document actions on the wire: each address, method and body, what a
 * refusal does, the record turned into an open document, and keepalive on the
 * last write.
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import {
  closeDocumentForChat,
  deleteDocumentForChat,
  fetchChatDocumentState,
  fetchOpenDocumentRecords,
  openDocumentForChat,
  persistChatDocumentState,
  readDocumentContentForChat,
  renameDocumentForChat,
  requestDocumentWrite,
  resolveDocumentExistsForChat,
  toActiveDocument,
} from '@/lib/ui/document-mode/chat-document-api'

const originalFetch = global.fetch
let fetchMock: jest.Mock

const answer = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, statusText: '', json: async () => body }) as unknown as Response

beforeEach(() => {
  fetchMock = jest.fn().mockResolvedValue(answer({ marker: 'answered' }))
  global.fetch = fetchMock as unknown as typeof fetch
})

afterAll(() => {
  global.fetch = originalFetch
})

function sent() {
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined]
  return {
    url,
    method: init?.method,
    headers: init?.headers,
    body: init?.body === undefined ? undefined : JSON.parse(init.body as string),
  }
}

const json = { 'Content-Type': 'application/json' }
const action = (name: string, body?: unknown) => ({
  url: `/api/v1/chats/c-1?action=${name}`,
  method: 'POST',
  headers: json,
  body,
})
const target = { filePath: 'Notes/log.md', scope: 'project' as const }

describe('document actions', () => {
  it('lists the open documents with no body', async () => {
    await expect(fetchOpenDocumentRecords('c-1')).resolves.toEqual({ marker: 'answered' })
    expect(sent()).toEqual(action('open-documents'))
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('body')
  })

  it.each([
    ['read-document', () => readDocumentContentForChat('c-1', target), target],
    ['resolve-document', () => resolveDocumentExistsForChat('c-1', target), target],
    ['open-document', () => openDocumentForChat('c-1', { scope: 'general', mode: 'split', targetFolder: 'Drafts' }), { scope: 'general', mode: 'split', targetFolder: 'Drafts' }],
    ['close-document', () => closeDocumentForChat('c-1', 'd-1'), { chatDocumentId: 'd-1' }],
    ['rename-document', () => renameDocumentForChat('c-1', 'The Log', 'd-1'), { newTitle: 'The Log', chatDocumentId: 'd-1' }],
    ['delete-document', () => deleteDocumentForChat('c-1', 'd-1'), { chatDocumentId: 'd-1' }],
  ] as const)('posts %s', async (name, call, body) => {
    await call()
    expect(sent()).toEqual(action(name, body))
  })

  it('throws with the server body when a close is refused', async () => {
    fetchMock.mockResolvedValue(answer({ error: 'still being written' }, 409))
    const error = await closeDocumentForChat('c-1', 'd-1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiFetchError)
    expect(error).toMatchObject({ status: 409, info: { error: 'still being written' } })
  })

  it("saves the pane's mode on the chat", async () => {
    await persistChatDocumentState('c-1', { documentMode: 'split', dividerPosition: 40 })
    expect(sent()).toEqual({
      url: '/api/v1/chats/c-1',
      method: 'PUT',
      headers: json,
      body: { chat: { documentMode: 'split', dividerPosition: 40 } },
    })
  })

  it('reads the chat for its document state', async () => {
    await expect(fetchChatDocumentState('c-1')).resolves.toEqual({ marker: 'answered' })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/chats/c-1', undefined)
  })
})

describe('requestDocumentWrite', () => {
  const write = { ...target, content: 'words', mtime: 4 }

  it('hands back the raw answer, a conflict included', async () => {
    const conflict = answer({}, 409)
    fetchMock.mockResolvedValue(conflict)
    await expect(requestDocumentWrite('c-1', write)).resolves.toBe(conflict)
    expect(sent()).toEqual(action('write-document', write))
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(false)
  })

  it('keeps the request alive for a page going away, only when the body fits', async () => {
    await requestDocumentWrite('c-1', write, true)
    await requestDocumentWrite('c-1', { ...write, content: 'x'.repeat(70 * 1024) }, true)
    expect(fetchMock.mock.calls.map((call) => call[1].keepalive)).toEqual([true, false])
  })
})

describe('toActiveDocument', () => {
  const record = { id: 'd-1', filePath: 'Notes/log.md', scope: 'document_store' as never, mountPoint: 'm-1' }

  it('takes the path for a title and leaves absent things empty', () => {
    const doc = toActiveDocument(record)
    expect(doc).toEqual({
      id: 'd-1',
      filePath: 'Notes/log.md',
      scope: 'document_store',
      mountPoint: 'm-1',
      mountPointName: null,
      displayTitle: 'Notes/log.md',
      content: '',
      mtime: undefined,
    })
    expect(doc).not.toHaveProperty('viewer')
  })

  it('carries the title, store name, content, time and viewer it was given', () => {
    const viewer = { kind: 'pdf' } as never
    expect(
      toActiveDocument({ ...record, displayTitle: 'The Log', mountPointName: 'Cabin' }, 'words', 9, viewer),
    ).toMatchObject({ displayTitle: 'The Log', mountPointName: 'Cabin', content: 'words', mtime: 9, viewer })
  })
})
