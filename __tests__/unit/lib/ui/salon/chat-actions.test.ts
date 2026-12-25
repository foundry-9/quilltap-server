/** The one spelling of a Salon `?action=` call. */

import { ApiFetchError } from '@/lib/query/fetcher'
import { postChatAction } from '@/lib/ui/salon/chat-actions'

const realFetch = global.fetch
const fetcher = jest.fn()

beforeEach(() => {
  fetcher.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({ done: true }) })
  global.fetch = fetcher as unknown as typeof fetch
})
afterEach(() => {
  global.fetch = realFetch
})

describe('postChatAction', () => {
  it('posts with no body and answers what the server said', async () => {
    await expect(postChatAction('c1', 'pause')).resolves.toEqual({ done: true })
    expect(fetcher).toHaveBeenCalledWith('/api/v1/chats/c1?action=pause', { method: 'POST' })
  })

  it('sends a body as JSON, empty or falsy bodies included', async () => {
    await postChatAction('c1', 'say', {})
    expect(fetcher).toHaveBeenCalledWith('/api/v1/chats/c1?action=say', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
  })

  it('can delete', async () => {
    await postChatAction('c1', 'impersonate', undefined, 'DELETE')
    expect(fetcher).toHaveBeenCalledWith('/api/v1/chats/c1?action=impersonate', { method: 'DELETE' })
  })

  it('throws the refusal with the server’s body', async () => {
    fetcher.mockResolvedValue({ ok: false, status: 409, statusText: 'Conflict', json: async () => ({ error: 'Busy' }) })
    const error = (await postChatAction('c1', 'pause').catch((e: unknown) => e)) as ApiFetchError
    expect(error).toBeInstanceOf(ApiFetchError)
    expect(error.info).toEqual({ error: 'Busy' })
  })
})
