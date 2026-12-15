/**
 * The character page re-reads the character lists after a save to a field
 * they carry, and only once the write has landed. New Chat seats a
 * character's default partner and the operator's characters from the list;
 * a re-read sent before the write cached the old answer for the list's stale
 * window, so a chat started straight after the change seated the old partner.
 *
 * Uses global jest (not @jest/globals) so the bare jest.mock factories hoist.
 */

import { act, renderHook } from '@testing-library/react'
import { createQueryWrapper } from '@/__tests__/helpers/renderWithQuery'
import { queryKeys } from '@/lib/query/keys'
import { useCharacterAutosave } from '@/components/characters/hooks/useCharacterAutosave'

jest.mock('@/components/workspace/workspace-tab-context', () => ({
  useWorkspaceTabVisible: () => true,
}))

jest.mock('@/lib/toast', () => ({
  showErrorToast: jest.fn(),
}))

const CHARACTER_ID = '11111111-1111-4111-8111-111111111111'

/** Resolves the pending PUT; the test decides when the write lands. */
let landWrite: () => void

beforeEach(() => {
  global.fetch = jest.fn(
    () =>
      new Promise((resolve) => {
        landWrite = () => resolve({ ok: true, status: 200, json: async () => ({}) } as Response)
      }),
  ) as unknown as typeof fetch
})

function setup() {
  const { wrapper, queryClient } = createQueryWrapper()
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries')
  const listInvalidations = () =>
    invalidate.mock.calls.filter(([filters]) => {
      const predicate = filters?.predicate
      return predicate ? predicate({ queryKey: queryKeys.characters.list() } as never) : false
    }).length
  const { result } = renderHook(() => useCharacterAutosave(CHARACTER_ID), { wrapper })
  return { result, listInvalidations }
}

describe('useCharacterAutosave — character list refresh', () => {
  it('re-reads the lists after a listed field lands, not before', async () => {
    const { result, listInvalidations } = setup()
    let saved: Promise<boolean> = Promise.resolve(false)
    act(() => {
      saved = result.current.saveNow({ controlledBy: 'user' }, 'failed')
    })
    expect(listInvalidations()).toBe(0)

    await act(async () => {
      landWrite()
      await saved
    })
    expect(listInvalidations()).toBe(1)
  })

  it('counts the default partner as a listed field', () => {
    const { result, listInvalidations } = setup()
    act(() => result.current.refreshListsFor({ defaultPartnerId: '22222222-2222-4222-8222-222222222222' }))
    expect(listInvalidations()).toBe(1)
  })

  it('leaves the lists alone for a field they do not carry', async () => {
    const { result, listInvalidations } = setup()
    let saved: Promise<boolean> = Promise.resolve(false)
    act(() => {
      saved = result.current.saveNow({ description: 'A quiet sort.' }, 'failed')
    })
    await act(async () => {
      landWrite()
      await saved
    })
    expect(listInvalidations()).toBe(0)
  })
})
