/** Calliope's reads and actions: addresses, methods, bodies and what comes back. */

import {
  createCalliopeChat,
  deleteCalliopeChat,
  discardProposal,
  fetchCalliopeChats,
  fetchCalliopeMessages,
  fetchCalliopePictureRoute,
  keepProposal,
  setCalliopeModel,
  tryProposal,
} from '@/lib/ui/theme-editor/calliope-client'

const originalFetch = global.fetch
const fetchMock = jest.fn()
const answer = (body: unknown) => fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => body })
const sent = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

beforeEach(() => {
  fetchMock.mockReset()
  answer({ ok: 1 })
  global.fetch = fetchMock as unknown as typeof fetch
})
afterAll(() => {
  global.fetch = originalFetch
})

const signal = new AbortController().signal

describe('reads', () => {
  it('lists a draft’s conversations', async () => {
    answer({ chats: [{ id: 'c1' }] })
    await expect(fetchCalliopeChats('a&b', signal)).resolves.toEqual([{ id: 'c1' }])
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/calliope?draftId=a%26b', { signal })
  })

  it('reads one conversation', async () => {
    await expect(fetchCalliopeMessages('c1', signal)).resolves.toEqual({ ok: 1 })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/calliope/c1/messages', { signal })
  })

  it('asks where a picture would go, past those tried', async () => {
    answer({ route: { kind: 'r' } })
    await expect(fetchCalliopePictureRoute(null, [], signal)).resolves.toEqual({ kind: 'r' })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/calliope?action=picture-route', { signal })
    await fetchCalliopePictureRoute('c1', ['d1', 'd2'])
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/calliope?action=picture-route&chatId=c1&tried=d1%2Cd2')
  })
})

describe('actions', () => {
  it('starts, deletes and re-models a conversation', async () => {
    await createCalliopeChat('d1')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/calliope', sent({ draftId: 'd1' }))
    await deleteCalliopeChat('c1')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/calliope/c1', { method: 'DELETE' })
    await setCalliopeModel('c1', 'prof')
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/v1/calliope/c1?action=set-model',
      sent({ connectionProfileId: 'prof' }, 'PATCH'),
    )
  })

  it.each([
    ['keep', keepProposal],
    ['discard', discardProposal],
    ['try', tryProposal],
  ] as const)('sends %s for a proposal', async (action, run) => {
    await expect(run('c1', 'p1')).resolves.toEqual({ ok: 1 })
    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/calliope/c1?action=${action}`, sent({ proposalId: 'p1' }))
  })
})
