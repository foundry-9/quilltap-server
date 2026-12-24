/**
 * Letters waiting for an unworn disguise: the addresses on each shelf, reading
 * them, and the date shown.
 */

import { disguiseHeldMailUrl, fetchHeldMail, sentLabel } from '@/lib/ui/disguises/held-mail'

const originalFetch = global.fetch
let fetchMock: jest.Mock

const answer = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, statusText: '', json: async () => body }) as unknown as Response

beforeEach(() => {
  fetchMock = jest.fn()
  global.fetch = fetchMock as unknown as typeof fetch
})

afterAll(() => {
  global.fetch = originalFetch
})

describe('held mail', () => {
  it('addresses the disguise on its own shelf', () => {
    expect(disguiseHeldMailUrl({ scope: 'general', id: null } as never, 'd-1', 'held-mail')).toBe(
      '/api/v1/disguises/d-1?action=held-mail',
    )
    expect(disguiseHeldMailUrl({ scope: 'project', id: 'p-1' } as never, 'd-1', 'discard-held-mail')).toBe(
      '/api/v1/projects/p-1/disguises/d-1?action=discard-held-mail',
    )
  })

  it('reads the letters, passing the abort signal', async () => {
    const letter = { id: 'l-1', fromName: 'Quenby', sentAt: '2026-03-04T05:06:00Z', body: 'Come at once.' }
    fetchMock.mockResolvedValue(answer({ letters: [letter] }))
    const { signal } = new AbortController()

    await expect(fetchHeldMail({ scope: 'general', id: null } as never, 'd-1', signal)).resolves.toEqual([letter])
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/disguises/d-1?action=held-mail', { signal })
  })

  it('reads no letters from an answer without them', async () => {
    fetchMock.mockResolvedValueOnce(answer({})).mockResolvedValueOnce(answer(undefined, 204))
    const shelf = { scope: 'general', id: null } as never
    await expect(fetchHeldMail(shelf, 'd-1')).resolves.toEqual([])
    await expect(fetchHeldMail(shelf, 'd-1')).resolves.toEqual([])
  })

  it('fails rather than counting none when the read is refused', async () => {
    fetchMock.mockResolvedValue(answer({ error: 'gone' }, 404))
    await expect(fetchHeldMail({ scope: 'general', id: null } as never, 'd-1')).rejects.toMatchObject({ status: 404 })
  })

  it("dates a letter in the reader's own words, and keeps an unreadable stamp", () => {
    const stamp = '2026-03-04T05:06:00Z'
    expect(sentLabel(stamp)).toBe(new Date(stamp).toLocaleString())
    expect(sentLabel(stamp)).not.toBe(stamp)
    expect(sentLabel('some Tuesday')).toBe('some Tuesday')
  })
})
