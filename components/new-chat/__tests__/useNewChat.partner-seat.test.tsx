/**
 * useNewChat — the default partner takes the operator's chair (#466).
 *
 * From Home, picking a character seated their default partner as the
 * operator's seat; from a character page's Start Chat (a seeded form) it did not,
 * because the seed read the partner once from the roster as it first landed
 * and the partner rule stood aside for seeded forms. This suite pins that a
 * seeded form gets the partner too — including when the roster first lands
 * without one and a refresh brings it — and that a chair the operator cleared
 * by hand, or a continuation's carried-over cast, is left alone.
 *
 * Uses global jest (not @jest/globals) so the bare jest.mock factories hoist.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient } from '@tanstack/react-query'
import { createQueryWrapper } from '@/__tests__/helpers/renderWithQuery'
import { queryKeys } from '@/lib/query/keys'
import { useNewChat, type UseNewChatOptions } from '../hooks/useNewChat'
import type { Character } from '../types'

jest.mock('@/components/workspace/useWorkspaceNavigate', () => ({
  useWorkspaceNavigate: () => jest.fn(),
}))

jest.mock('@/hooks/useRealtime', () => ({
  useRealtimeTopic: () => undefined,
}))

jest.mock('@/lib/toast', () => ({
  showSuccessToast: jest.fn(),
  showErrorToast: jest.fn(),
}))

const HERO_ID = '11111111-1111-4111-8111-111111111111'
const PERSONA_ID = '22222222-2222-4222-8222-222222222222'
const PROFILE_ID = 'profile-1'

const PERSONA: Character = { id: PERSONA_ID, name: 'Wren Ashdown', controlledBy: 'user' }
const heroWith = (partnerId: string | null): Character => ({
  id: HERO_ID,
  name: 'Captain Ostrander',
  controlledBy: 'llm',
  defaultPartnerId: partnerId,
})

/** The roster the stub serves; tests swap it to simulate a refreshed row. */
let roster: Character[]
/** How long the stub takes to answer a roster read. */
let rosterDelayMs = 0

function installFetchStub() {
  global.fetch = jest.fn(async (url: string) => {
    if (rosterDelayMs && url.startsWith('/api/v1/characters') && !url.includes('action=')) {
      await new Promise((resolve) => setTimeout(resolve, rosterDelayMs))
    }
    const body = (() => {
      if (url.includes('action=casting-defaults')) return { defaults: null }
      if (url.startsWith('/api/v1/characters')) return { characters: roster }
      if (url.startsWith('/api/v1/connection-profiles')) return { profiles: [{ id: PROFILE_ID, name: 'P' }] }
      if (url.startsWith('/api/v1/image-profiles')) return { profiles: [] }
      if (url.startsWith('/api/v1/projects')) return { projects: [] }
      if (url.startsWith('/api/v1/roleplay-templates')) return []
      if (url.startsWith('/api/v1/settings/chat')) return {}
      if (url.startsWith('/api/v1/groups?action=scenarios')) return { groupScenarios: [] }
      return { scenarios: [] }
    })()
    return { ok: true, status: 200, statusText: 'OK', json: async () => body }
  }) as unknown as typeof fetch
}

async function renderLoaded(options: UseNewChatOptions) {
  const { wrapper, queryClient } = createQueryWrapper()
  const hook = renderHook(() => useNewChat(options), { wrapper })
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  return { ...hook, queryClient }
}

const seats = (result: { current: ReturnType<typeof useNewChat> }) =>
  result.current.selectedCharacters.map((sc) => [sc.character.id, sc.controlledBy])

beforeEach(() => {
  jest.clearAllMocks()
  rosterDelayMs = 0
  installFetchStub()
})

describe('useNewChat — the default partner on a seeded form (#466)', () => {
  it('seats the partner as the operator when the dialog is opened from a character page', async () => {
    roster = [heroWith(PERSONA_ID), PERSONA]
    const { result } = await renderLoaded({ initialCharacterId: HERO_ID })
    await waitFor(() =>
      expect(seats(result)).toEqual([
        [HERO_ID, 'llm'],
        [PERSONA_ID, 'user'],
      ]),
    )
  })

  it('seats the partner once a roster refresh brings it, after a seed from a row without one', async () => {
    // Two personas, so no sole one is added while the partner is missing.
    const mina: Character = { id: '55555555-5555-4555-8555-555555555555', name: 'Mina', controlledBy: 'user' }
    roster = [heroWith(null), PERSONA, mina]
    const { result, queryClient } = await renderLoaded({ initialCharacterId: HERO_ID })
    await waitFor(() => expect(result.current.castSeeded).toBe(true))
    expect(seats(result)).toEqual([[HERO_ID, 'llm']])

    roster = [heroWith(PERSONA_ID), PERSONA, mina]
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.characters.all })
    })

    await waitFor(() =>
      expect(seats(result)).toEqual([
        [HERO_ID, 'llm'],
        [PERSONA_ID, 'user'],
      ]),
    )
  })

  it('seats the partner the server has, not the one in a stale cached roster', async () => {
    // The character page changed the partner from Mina to Wren just before
    // the dialog opened: the cached list still names Mina and is being re-read.
    const mina: Character = { id: '55555555-5555-4555-8555-555555555555', name: 'Mina', controlledBy: 'user' }
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 0 } },
    })
    queryClient.setQueryData(queryKeys.characters.list(), { characters: [heroWith(mina.id), PERSONA, mina] })
    roster = [heroWith(PERSONA_ID), PERSONA, mina]
    // The re-read lands well after everything else the dialog loads.
    rosterDelayMs = 150
    const { wrapper } = createQueryWrapper(queryClient)
    const { result } = renderHook(() => useNewChat({ initialCharacterId: HERO_ID }), { wrapper })

    await waitFor(() => expect(result.current.castSeeded).toBe(true))
    expect(seats(result)).toEqual([
      [HERO_ID, 'llm'],
      [PERSONA_ID, 'user'],
    ])
  })

  it('offers no roster to pick from until a stale cached one has been re-read', async () => {
    // Picked and ticked during the re-read, this character read as the
    // operator's choice of seat, and their own character never joined.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 0 } },
    })
    queryClient.setQueryData(queryKeys.characters.list(), { characters: [heroWith(null), PERSONA] })
    queryClient.setQueryData(queryKeys.connectionProfiles.all, { profiles: [{ id: PROFILE_ID, name: 'P' }] })
    roster = [heroWith(null), PERSONA]
    rosterDelayMs = 150
    const { wrapper } = createQueryWrapper(queryClient)
    const { result } = renderHook(() => useNewChat({}), { wrapper })
    expect(result.current.characters).toHaveLength(2)
    expect(result.current.loading).toBe(true)

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.castSeeded).toBe(true)
    act(() => {
      result.current.setSelectedCharacters([
        { character: heroWith(null), connectionProfileId: PROFILE_ID, controlledBy: 'llm' },
      ])
    })
    act(() => result.current.setSeatPlayed(HERO_ID, true))
    expect(seats(result)).toEqual([[HERO_ID, 'user'], [PERSONA_ID, 'user']])
  })

  it('leaves a chair the operator cleared by hand empty through a roster refresh', async () => {
    roster = [heroWith(PERSONA_ID), PERSONA]
    const { result, queryClient } = await renderLoaded({ initialCharacterId: HERO_ID })
    await waitFor(() => expect(seats(result)).toHaveLength(2))

    act(() => {
      result.current.setSelectedCharacters((prev) => prev.filter((sc) => sc.controlledBy !== 'user'))
    })
    roster = [heroWith(PERSONA_ID), { ...PERSONA }]
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.characters.all })
    })

    expect(seats(result)).toEqual([[HERO_ID, 'llm']])
  })

  it('does not add a partner to a continuation that carried over no operator seat', async () => {
    roster = [heroWith(PERSONA_ID), PERSONA]
    const { result } = await renderLoaded({
      continuationFromChatId: 'source-chat',
      initialSelectedCharacterIds: [HERO_ID],
      initialUserCharacterIds: [],
    })
    await waitFor(() => expect(seats(result)).toEqual([[HERO_ID, 'llm']]))
    // Give the partner effect a chance to (wrongly) fire.
    await act(async () => {
      await Promise.resolve()
    })
    expect(seats(result)).toEqual([[HERO_ID, 'llm']])
  })

  it('still seats the partner when the character is picked by hand on an unseeded form', async () => {
    roster = [heroWith(PERSONA_ID), PERSONA]
    const { result } = await renderLoaded({})
    act(() => {
      result.current.setSelectedCharacters([
        { character: heroWith(PERSONA_ID), connectionProfileId: PROFILE_ID, controlledBy: 'llm' },
      ])
    })
    await waitFor(() =>
      expect(seats(result)).toEqual([
        [HERO_ID, 'llm'],
        [PERSONA_ID, 'user'],
      ]),
    )
  })
})

describe('useNewChat — the default seat rule and continuations (#671)', () => {
  const PELL: Character = { id: '33333333-3333-4333-8333-333333333333', name: 'Pell', controlledBy: 'llm' }

  it("adds the instance's only persona when the character has no partner", async () => {
    roster = [heroWith(null), PERSONA, PELL]
    const { result } = await renderLoaded({ initialCharacterId: HERO_ID })
    await waitFor(() => expect(seats(result)).toEqual([[HERO_ID, 'llm'], [PERSONA_ID, 'user']]))
    expect(result.current.castSeeded).toBe(true)
  })

  it('leaves the choice to the operator when there is no partner and no sole persona', async () => {
    roster = [heroWith(null), PELL, PERSONA, { ...PERSONA, id: '44444444-4444-4444-8444-444444444444', name: 'Mina' }]
    const { result } = await renderLoaded({ initialCharacterId: HERO_ID })
    await waitFor(() => expect(result.current.castSeeded).toBe(true))
    expect(seats(result)).toEqual([[HERO_ID, 'llm']])
    expect(result.current.blocker).toBe('Choose at least one character to chat as.')
  })

  it('ticks a persona already in a cast picked by hand', async () => {
    roster = [heroWith(null), PERSONA, PELL]
    const { result } = await renderLoaded({})
    await waitFor(() => expect(result.current.castSeeded).toBe(true))
    act(() => {
      result.current.setSelectedCharacters([
        { character: heroWith(null), connectionProfileId: PROFILE_ID, controlledBy: 'llm' },
        { character: PERSONA, connectionProfileId: PROFILE_ID, controlledBy: 'llm' },
      ])
    })
    await waitFor(() => expect(seats(result)).toEqual([[HERO_ID, 'llm'], [PERSONA_ID, 'user']]))
  })

  it('carries every played seat of a continuation, ticked', async () => {
    roster = [heroWith(null), PERSONA, PELL]
    const { result } = await renderLoaded({
      continuationFromChatId: 'source-chat',
      initialSelectedCharacterIds: [HERO_ID],
      initialUserCharacterIds: [PERSONA_ID, PELL.id],
    })
    await waitFor(() => expect(seats(result)).toEqual([[HERO_ID, 'llm'], [PERSONA_ID, 'user'], [PELL.id, 'user']]))
  })

  it("opens an autonomous room's continuation as a room, with nobody played", async () => {
    roster = [heroWith(null), PERSONA, PELL]
    const { result } = await renderLoaded({
      continuationFromChatId: 'source-chat',
      initialSelectedCharacterIds: [HERO_ID, PELL.id],
      initialAutonomous: true,
    })
    await waitFor(() => expect(seats(result)).toEqual([[HERO_ID, 'llm'], [PELL.id, 'llm']]))
    expect(result.current.state.autonomous.enabled).toBe(true)
  })
})
