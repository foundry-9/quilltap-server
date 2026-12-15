/**
 * `restoreDraft` re-seeds the composer value from the saved draft. The Salon
 * calls it when the composer gives way to the seatless notice, so a composer
 * that comes back is seeded with what was typed, not with the page's stale
 * `input` (whose next keystroke would overwrite the saved draft).
 */
import { renderHook, act } from '@testing-library/react'

import { useDraftPersistence } from '@/app/salon/[id]/hooks/useDraftPersistence'

describe('useDraftPersistence.restoreDraft', () => {
  beforeEach(() => localStorage.clear())

  it('reads the newest saved draft again after mount', () => {
    const setInput = jest.fn()
    localStorage.setItem('quilltap-draft-chat-1', 'first draft')
    const { result } = renderHook(() => useDraftPersistence({ chatId: 'chat-1', setInput }))
    expect(setInput).toHaveBeenLastCalledWith('first draft')

    // The editor flushed newer words as it unmounted.
    act(() => result.current.persistDraft('the words typed since'))
    act(() => result.current.restoreDraft())

    expect(setInput).toHaveBeenLastCalledWith('the words typed since')
  })
})
