/**
 * The chat-settings row's one write and its cache read.
 */

import { QueryClient } from '@tanstack/query-core'

import { ApiFetchError } from '@/lib/query/fetcher'
import { putChatSettings, readChatSettings } from '@/lib/settings/chat-settings-row'

describe('the chat-settings row', () => {
  const realFetch = global.fetch
  const fetchMock = jest.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterAll(() => {
    global.fetch = realFetch
  })

  it('PUTs the patch and answers with the saved row', async () => {
    const saved = { id: 'cs', composerEmoji: true }
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => saved })
    const signal = new AbortController().signal

    await expect(putChatSettings({ composerEmoji: true }, signal)).resolves.toEqual(saved)

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/settings/chat', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{"composerEmoji":true}',
      signal,
    })
  })

  it('throws the server’s refusal', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, statusText: 'Bad', json: async () => ({ error: 'No' }) })
    const failure = await putChatSettings({ timezone: 'Nowhere' }).catch((e) => e)
    expect(failure).toBeInstanceOf(ApiFetchError)
    expect(failure.status).toBe(400)
    expect(failure.info).toEqual({ error: 'No' })
  })

  it('reads the row as the cache now holds it', () => {
    const client = new QueryClient()
    expect(readChatSettings(client)).toBeUndefined()
    client.setQueryData(['settings', 'chat'], { id: 'cs', timezone: 'UTC' })
    expect(readChatSettings(client)).toEqual({ id: 'cs', timezone: 'UTC' })
    client.clear()
  })
})
