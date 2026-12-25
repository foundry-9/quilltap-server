/**
 * The chat-less document actions: address and body, keepalive on the last
 * write, and the sentence read from a failed answer.
 */

import { postDocumentsAction, responseError } from '@/lib/ui/document-mode/standalone-document-api'

const originalFetch = global.fetch
let fetchMock: jest.Mock

beforeEach(() => {
  fetchMock = jest.fn().mockResolvedValue({ status: 409 })
  global.fetch = fetchMock as unknown as typeof fetch
})

afterAll(() => {
  global.fetch = originalFetch
})

describe('postDocumentsAction', () => {
  it('posts the body to the action and hands back the raw answer', async () => {
    await expect(postDocumentsAction('write-document', { content: 'words' })).resolves.toEqual({ status: 409 })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/documents?action=write-document', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"content":"words"}',
      keepalive: false,
    })
  })

  it('keeps the request alive only when asked and the body fits', async () => {
    await postDocumentsAction('write-document', { content: 'words' }, true)
    await postDocumentsAction('write-document', { content: 'x'.repeat(70 * 1024) }, true)
    expect(fetchMock.mock.calls.map((call) => call[1].keepalive)).toEqual([true, false])
  })
})

describe('responseError', () => {
  const res = (json: () => Promise<unknown>) => ({ json }) as unknown as Response

  it("reads the server's sentence", async () => {
    await expect(responseError(res(async () => ({ error: 'The store is closed' })), 'fallback')).resolves.toBe(
      'The store is closed',
    )
  })

  it('falls back for a body with no sentence or no JSON', async () => {
    await expect(responseError(res(async () => ({})), 'Could not open')).resolves.toBe('Could not open')
    await expect(
      responseError(res(async () => {
        throw new SyntaxError('not JSON')
      }), 'Could not open'),
    ).resolves.toBe('Could not open')
  })
})
