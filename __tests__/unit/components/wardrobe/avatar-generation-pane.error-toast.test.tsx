/**
 * #651: "Preview" on a character with no appearance raised a sticky error
 * toast; after a description was added, the next Preview succeeded and saved
 * the portrait, but the red toast from the first try stayed on screen. The
 * error toast now carries the action's stable id, so a second failure replaces
 * it and the next success dismisses it. Uses the real toast door.
 */

import React from 'react'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { AvatarGenerationPane } from '@/components/wardrobe/AvatarGenerationPane'
import { fetchJson } from '@/lib/fetch-helpers'
import { dismissToast, showErrorToast } from '@/lib/toast'

jest.mock('@/lib/hooks/use-profiles', () => ({
  useImageProfilesQuery: () => ({
    data: [{ id: 'p1', name: 'Image', provider: 'OPENAI', modelName: 'gpt-image-1-mini', isDefault: true }],
  }),
}))
jest.mock('@/lib/fetch-helpers', () => ({ fetchJson: jest.fn() }))
jest.mock('@/lib/download-utils', () => ({ triggerDownload: jest.fn() }))

const mockFetchJson = fetchJson as jest.Mock

const NO_APPEARANCE = 'No appearance data available — add a physical description or equip wardrobe items first'

function toastTexts(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-toast-container] [data-toast-id]')).map(
    (el) => el.firstElementChild?.textContent ?? '',
  )
}

describe('AvatarGenerationPane error toast (#651)', () => {
  const unrelated: string[] = []

  afterEach(async () => {
    await act(async () => {
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-toast-id]'))) {
        dismissToast(el.dataset.toastId!)
      }
      for (const id of unrelated.splice(0)) dismissToast(id)
    })
    mockFetchJson.mockReset()
  })

  it('dismisses the preview error when the same preview next succeeds', async () => {
    mockFetchJson
      .mockResolvedValueOnce({ ok: false, status: 400, error: NO_APPEARANCE })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { url: '/api/v1/files/f1', fileId: 'f1' } })
    renderWithQuery(<AvatarGenerationPane characterId="c1" characterName="Odile" chatId={null} slots={{} as never} />)

    // Another action's error must survive this one's success.
    await act(async () => {
      unrelated.push(showErrorToast('Some other action failed'))
    })

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(toastTexts()).toContain(NO_APPEARANCE), { timeout: 4000 })

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close preview' })).toBeTruthy(), { timeout: 4000 })
    await waitFor(() => expect(toastTexts()).not.toContain(NO_APPEARANCE), { timeout: 4000 })
    expect(toastTexts()).toContain('Some other action failed')
  })

  it('replaces the preview error when a retry fails again, leaving one toast', async () => {
    mockFetchJson
      .mockResolvedValueOnce({ ok: false, status: 400, error: NO_APPEARANCE })
      .mockResolvedValueOnce({ ok: false, status: 502, error: 'The image provider refused the portrait' })
    renderWithQuery(<AvatarGenerationPane characterId="c1" characterName="Odile" chatId={null} slots={{} as never} />)

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(toastTexts()).toContain(NO_APPEARANCE), { timeout: 4000 })

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(toastTexts()).toEqual(['The image provider refused the portrait']), { timeout: 4000 })
  })

  it('clears the in-chat generation error on the next success too', async () => {
    mockFetchJson
      .mockResolvedValueOnce({ ok: false, status: 500, error: 'The queue would not take it' })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { queued: true } })
    renderWithQuery(<AvatarGenerationPane characterId="c1" characterName="Odile" chatId="chat-9" slots={{} as never} />)

    fireEvent.click(screen.getByRole('button', { name: 'Generate avatar' }))
    await waitFor(() => expect(toastTexts()).toContain('The queue would not take it'), { timeout: 4000 })

    fireEvent.click(screen.getByRole('button', { name: 'Generate avatar' }))
    await waitFor(() => expect(toastTexts()).not.toContain('The queue would not take it'), { timeout: 4000 })
    expect(toastTexts().some((t) => t.startsWith('Avatar generation queued'))).toBe(true)
  })
})
