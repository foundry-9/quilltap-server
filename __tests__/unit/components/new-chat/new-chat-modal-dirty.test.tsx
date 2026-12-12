/**
 * #619 — the New Chat dialog guards typed work. Starting-scenario notes or a
 * typed date-and-time field make it `dirty`, so Escape asks "Discard changes"
 * before closing; with nothing typed it closes at once.
 */

import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NewChatModal } from '@/components/new-chat/NewChatModal'
import { hasTypedNewChatWork } from '@/components/new-chat/hooks/useNewChat'
import type { NewChatFormState } from '@/components/new-chat/types'
import type { TimestampConfig } from '@/lib/schemas/types'

let mockHasTypedWork = false

jest.mock('@/components/new-chat/NewChatFormContext', () => ({
  NewChatFormProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useNewChatForm: () => ({
    loading: false,
    creating: false,
    selectedCharacters: [],
    state: { autonomous: { enabled: false } },
    handleCreateChat: jest.fn(),
    continuationFromChatId: null,
    hasTypedWork: mockHasTypedWork,
  }),
}))
jest.mock('@/components/new-chat/NewChatDialogBody', () => ({
  NewChatDialogBody: () => <textarea aria-label="Scenario notes" />,
  useNewChatCanSubmit: () => false,
}))

describe('NewChatModal dirty guard (#619)', () => {
  it('asks before Escape throws typed notes away', async () => {
    mockHasTypedWork = true
    const onClose = jest.fn()
    render(<NewChatModal onClose={onClose} characterId="c1" characterName="Odile" />)

    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })

    const confirm = await screen.findByRole('alertdialog', {}, { timeout: 4000 })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes at once on Escape when nothing is typed', async () => {
    mockHasTypedWork = false
    const onClose = jest.fn()
    render(<NewChatModal onClose={onClose} characterId="c1" characterName="Odile" />)

    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('hasTypedNewChatWork (#619)', () => {
  const base = { scenario: '', timestampConfig: null } as unknown as NewChatFormState
  const ts = (over: Partial<TimestampConfig> = {}): TimestampConfig =>
    ({ mode: 'START_ONLY', format: 'FRIENDLY', useFictionalTime: false, autoPrepend: true, intervalMinutes: 15, ...over }) as TimestampConfig

  it('is false for an untouched form', () => {
    expect(hasTypedNewChatWork(base, null)).toBe(false)
  })

  it('is true once scenario notes are typed', () => {
    expect(hasTypedNewChatWork({ ...base, scenario: 'A rainy quay at dusk.' }, null)).toBe(true)
    expect(hasTypedNewChatWork({ ...base, scenario: '   ' }, null)).toBe(false)
  })

  it('counts a typed date-and-time field, not a changed choice', () => {
    expect(hasTypedNewChatWork({ ...base, timestampConfig: ts({ customFormat: 'yyyy' }) }, ts())).toBe(true)
    expect(hasTypedNewChatWork({ ...base, timestampConfig: ts({ fictionalBaseTimestamp: '1925-06-01T20:00' }) }, null)).toBe(true)
    expect(hasTypedNewChatWork({ ...base, timestampConfig: ts({ mode: 'EVERY_MESSAGE' }) }, ts())).toBe(false)
    // What the dialog opened with is not typed work.
    expect(hasTypedNewChatWork({ ...base, timestampConfig: ts({ timezone: 'Europe/Paris' }) }, ts({ timezone: 'Europe/Paris' }))).toBe(false)
  })
})
