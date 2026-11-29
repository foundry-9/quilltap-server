/**
 * The character wardrobe loader is one read of the server's merge.
 *
 * The server's pool (`?shared=true`) does the tier walk, the shadowing and the
 * archived rule; the hook's job is to ask for the right project context,
 * keep what came back as it came (each item's `origin` and `wear`), and say
 * when it has looked. Nothing is merged in the browser, so a second tier
 * request here would be a regression.
 */

import { renderHook as rtlRenderHook, waitFor } from '@testing-library/react'
import { createQueryWrapper } from '../../../helpers/renderWithQuery'

import { useCharacterWardrobeItems } from '@/lib/hooks/use-character-wardrobe-items'
import { queryKeys } from '@/lib/query/keys'

/** Every hook here reads through TanStack Query; each render gets a fresh client. */
const renderHook = ((callback: never, options?: object) =>
  rtlRenderHook(callback, { wrapper: createQueryWrapper().wrapper, ...options })) as typeof rtlRenderHook

const mockFetch = jest.fn() as jest.MockedFunction<typeof fetch>

const CHARACTER = { scope: 'character', id: 'char-1', name: 'Bertie' }
const GENERAL = { scope: 'general', id: null, name: 'Quilltap General' }
const PROJECT = { scope: 'project', id: 'P1', name: 'Thornfield' }
const WEAR = { wearCount: 2, firstWornAt: null, lastWornAt: null, lastWornChatId: null }

function ok(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

function routeTo(table: Record<string, unknown>): void {
  mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (!(url in table)) throw new Error(`unexpected fetch: ${url}`)
    return ok(table[url])
  })
}

const requested = () => mockFetch.mock.calls.map(([input]) => String(input))

beforeEach(() => {
  mockFetch.mockReset()
  global.fetch = mockFetch
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  jest.restoreAllMocks()
})

it('reads the merged pool once and keeps each item’s origin and wear as the server sent them', async () => {
  routeTo({
    '/api/v1/characters/char-1/wardrobe?shared=true': {
      mountPointId: 'vault-1',
      projectId: null,
      wardrobeItems: [
        { id: 'coat', title: 'My coat', origin: CHARACTER, wear: WEAR },
        { id: 'hat', title: 'Hat', origin: GENERAL, wear: WEAR },
      ],
    },
  })

  const { result } = renderHook(() => useCharacterWardrobeItems('char-1'))

  expect(result.current.fetched).toBe(false)
  await waitFor(() => expect(result.current.fetched).toBe(true))
  expect(requested()).toEqual(['/api/v1/characters/char-1/wardrobe?shared=true'])
  expect(result.current.items.map((i) => [i.id, i.origin])).toEqual([
    ['coat', CHARACTER],
    ['hat', GENERAL],
  ])
  expect(result.current.items[0].wear).toEqual(WEAR)
  expect(result.current.projectId).toBeNull()
  expect(result.current.loading).toBe(false)
})

it('asks for archived items with includeArchived', async () => {
  routeTo({
    '/api/v1/characters/char-1/wardrobe?shared=true&includeArchived=true': {
      wardrobeItems: [{ id: 'coat', title: 'My old coat', origin: CHARACTER, archivedAt: '2026-10-01T00:00:00.000Z' }],
    },
  })

  const { result } = renderHook(() => useCharacterWardrobeItems('char-1', { includeArchived: true }))

  await waitFor(() => expect(result.current.fetched).toBe(true))
  expect(result.current.items.map((i) => i.title)).toEqual(['My old coat'])
})

it('hands the chat to the server and reports the project it resolved', async () => {
  routeTo({
    '/api/v1/characters/char-1/wardrobe?shared=true&chatId=chat-1': {
      projectId: 'P1',
      wardrobeItems: [{ id: 'apron', title: 'Apron', origin: PROJECT }],
    },
  })

  const { result } = renderHook(() => useCharacterWardrobeItems('char-1', { chatId: 'chat-1' }))

  await waitFor(() => expect(result.current.fetched).toBe(true))
  // No chat read of its own: the server resolves the chat's project.
  expect(requested()).toEqual(['/api/v1/characters/char-1/wardrobe?shared=true&chatId=chat-1'])
  expect(result.current.projectId).toBe('P1')
  expect(result.current.items[0].origin).toEqual(PROJECT)
})

it('sends an explicit project instead of the chat', async () => {
  routeTo({
    '/api/v1/characters/char-1/wardrobe?shared=true&projectId=P1': { projectId: 'P1', wardrobeItems: [] },
  })

  const { result } = renderHook(() =>
    useCharacterWardrobeItems('char-1', { projectId: 'P1', chatId: 'chat-1' }),
  )

  await waitFor(() => expect(result.current.fetched).toBe(true))
  expect(requested()).toEqual(['/api/v1/characters/char-1/wardrobe?shared=true&projectId=P1'])
  expect(result.current.projectId).toBe('P1')
})

it('reads nothing without a character', () => {
  const { result } = renderHook(() => useCharacterWardrobeItems(null, { projectId: 'P1' }))

  expect(mockFetch).not.toHaveBeenCalled()
  expect(result.current).toEqual({ items: [], loading: false, fetched: false, projectId: 'P1' })
})

it('keys the read under the wardrobe lists prefix, so mutations and the realtime topic refresh it', () => {
  const key = queryKeys.wardrobe.pool('char-1', { projectId: null, chatId: null, includeArchived: false })
  expect(key.slice(0, queryKeys.wardrobe.lists.length)).toEqual([...queryKeys.wardrobe.lists])
})
