/**
 * The dice request: the preview that becomes a pending chip, the direct roll,
 * and the sentence a refusal gives.
 */

import { requestRngDirect, requestRngPendingResult } from '@/lib/ui/salon/rng-request'

const realFetch = global.fetch
let fetchMock: jest.Mock

beforeEach(() => {
  fetchMock = jest.fn()
  global.fetch = fetchMock as unknown as typeof fetch
})

afterAll(() => {
  global.fetch = realFetch
})

const answer = (payload: unknown) => fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => payload })
const refuse = (json: () => Promise<unknown>) =>
  fetchMock.mockResolvedValue({ ok: false, status: 400, statusText: 'Bad Request', json })

const result = { summary: '4', formattedText: 'Rolled 4', requestPrompt: 'a d6', arguments: { type: 6, rolls: 1 } }

describe('requestRngPendingResult', () => {
  it('asks for a preview and shapes it as a chip', async () => {
    answer({ preview: true, result })
    await expect(requestRngPendingResult('c-1', { type: 6, rolls: 2 })).resolves.toEqual({
      tool: 'rng',
      displayName: 'Random Number Generator',
      icon: '🎲',
      summary: '4',
      formattedResult: 'Rolled 4',
      requestPrompt: 'a d6',
      arguments: { type: 6, rolls: 1 },
      success: true,
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/v1/chats/c-1?action=rng')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ type: 6, rolls: 2, preview: true })
  })

  it.each([[{ result }], [{ preview: true }]])('rejects an answer that is no preview (%p)', async (payload) => {
    answer(payload)
    await expect(requestRngPendingResult('c-1', { type: 'flip_coin', rolls: 1 })).rejects.toThrow(
      'RNG did not return a preview',
    )
  })

  it("gives the server's message before its error label", async () => {
    refuse(async () => ({ error: 'Validation error', message: 'Too many dice' }))
    await expect(requestRngPendingResult('c-1', { type: 6, rolls: 999 })).rejects.toThrow('Too many dice')
    refuse(async () => ({ error: 'No such chat' }))
    await expect(requestRngPendingResult('c-1', { type: 6, rolls: 1 })).rejects.toThrow('No such chat')
    refuse(async () => ({}))
    await expect(requestRngPendingResult('c-1', { type: 6, rolls: 1 })).rejects.toThrow('RNG failed')
  })

  it('passes a failure with no body through', async () => {
    refuse(async () => {
      throw new Error('not json')
    })
    await expect(requestRngPendingResult('c-1', { type: 6, rolls: 1 })).rejects.toMatchObject({ status: 400 })
    fetchMock.mockRejectedValue(new Error('offline'))
    await expect(requestRngPendingResult('c-1', { type: 6, rolls: 1 })).rejects.toThrow('offline')
  })
})

describe('requestRngDirect', () => {
  it('has the server post the roll', async () => {
    answer({ result: { formattedText: 'Tails' } })
    await expect(requestRngDirect('c-1', { type: 'flip_coin', rolls: 1 })).resolves.toEqual({ formattedText: 'Tails' })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ type: 'flip_coin', rolls: 1, preview: false })
  })
})
