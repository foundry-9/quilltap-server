/**
 * The disguises a character can be given: how the pool is asked for and how the
 * pickers group it by shelf.
 */

import { groupDisguisesByShelf, reachableDisguisesQuery, type ReachableDisguise } from '@/lib/ui/disguises/reach'

type Scope = 'character' | 'group' | 'project' | 'general'
const disguise = (name: string, scope: Scope, id: string | null, shelf: string, archivedAt: string | null = null) =>
  ({ name, archivedAt, origin: { scope, id, name: shelf } }) as unknown as ReachableDisguise

describe('groupDisguisesByShelf', () => {
  it('orders the shelves own, group, project, General, and each by name', () => {
    const shelves = groupDisguisesByShelf([
      disguise('Zed', 'general', null, 'Quilltap General'),
      disguise('Porter', 'project', 'p1', 'The Voyage'),
      disguise('Sailor', 'group', 'g2', 'Walrus Club'),
      disguise('Cook', 'group', 'g1', 'Badger Club'),
      disguise('Widow', 'character', 'c1', 'Imogen'),
      disguise('The Duke', 'character', 'c1', 'Imogen'),
      disguise('Abbot', 'general', null, 'Quilltap General'),
    ])

    expect(shelves.map((s) => [s.key, s.disguises.map((d) => d.name)])).toEqual([
      ['character:c1', ['The Duke', 'Widow']],
      ['group:g1', ['Cook']],
      ['group:g2', ['Sailor']],
      ['project:p1', ['Porter']],
      ['general:', ['Abbot', 'Zed']],
    ])
    expect(shelves[1].origin).toEqual({ scope: 'group', id: 'g1', name: 'Badger Club' })
  })

  it('leaves out the archived, and a shelf that held nothing else', () => {
    expect(groupDisguisesByShelf([disguise('Old', 'general', null, 'G', '2026-01-01T00:00:00.000Z')])).toEqual([])
  })
})

describe('reachableDisguisesQuery', () => {
  const realFetch = global.fetch
  const fetchMock = jest.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ disguises: [] }) })
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterAll(() => {
    global.fetch = realFetch
  })

  const ask = async (opts?: { projectId?: string | null; chatId?: string | null }) => {
    const query = reachableDisguisesQuery('c1', opts)
    const signal = new AbortController().signal
    await expect(query.queryFn({ signal })).resolves.toEqual({ disguises: [] })
    expect(fetchMock.mock.calls[0][1]).toEqual({ signal })
    return { key: query.queryKey, url: fetchMock.mock.calls[0][0] }
  }

  it('asks for the character alone', async () => {
    expect(await ask()).toEqual({
      key: ['disguises', 'reach', 'c1', null],
      url: '/api/v1/characters/c1/disguises?action=reach',
    })
  })

  it('names the project when known, and then not the chat', async () => {
    expect(await ask({ projectId: 'p1', chatId: 'h1' })).toEqual({
      key: ['disguises', 'reach', 'c1', 'p1'],
      url: '/api/v1/characters/c1/disguises?action=reach&projectId=p1',
    })
  })

  it('names the chat without a project, under a key of its own', async () => {
    expect(await ask({ projectId: null, chatId: 'h1' })).toEqual({
      key: ['disguises', 'reach', 'c1', 'chat:h1'],
      url: '/api/v1/characters/c1/disguises?action=reach&chatId=h1',
    })
  })
})
