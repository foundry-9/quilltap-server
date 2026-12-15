/**
 * @jest-environment jsdom
 *
 * Regression coverage for useImageActions:
 *
 * - #297 — the hook froze the character list it was first handed. The viewer
 *   opens before the characters query resolves, so that list was empty and
 *   every "Saved to …'s photo album" toast read "character". The hook must
 *   read the list it is given now.
 * - #260 — an album picture has no images-v2 FileEntry, so "Save to gallery"
 *   must post its `linkId`, and only a plain image posts `fileId`.
 * - Share: offered only where the page can share, and sent the picture's own
 *   URL, filename and type.
 */

import { act, renderHook } from '@testing-library/react'
import { useImageActions } from '@/components/images/image-detail/hooks/useImageActions'
import type { Character, ImageData } from '@/components/images/image-detail/types'
import { showSuccessToast } from '@/lib/toast'

jest.mock('@/lib/toast', () => ({
  showSuccessToast: jest.fn(),
  showErrorToast: jest.fn(),
  showWarningToast: jest.fn(),
  showInfoToast: jest.fn(),
}))

jest.mock('@/lib/download-utils', () => ({
  triggerDownload: jest.fn(),
}))

jest.mock('@/lib/clipboard-utils', () => ({
  copyImageToClipboard: jest.fn(),
}))

const image: ImageData = {
  id: 'img-1',
  filename: 'conservatory.webp',
  filepath: '/files/conservatory.webp',
  mimeType: 'image/webp',
  size: 1024,
  createdAt: '2026-08-01T00:00:00.000Z',
}

const EMPTY: Character[] = []
const CAST: Character[] = [{ id: 'char-1', name: 'Bertram' }]

// jest.setup replaces global.fetch with a plain jest.fn; own it per test.
const mockFetch = jest.fn()
function respond(body: unknown, ok = true) {
  mockFetch.mockResolvedValueOnce({ ok, status: ok ? 200 : 500, json: async () => body })
}

beforeEach(() => {
  mockFetch.mockReset()
  global.fetch = mockFetch as unknown as typeof fetch
  ;(showSuccessToast as jest.Mock).mockClear()
})

describe('useImageActions — #297 (stale character names)', () => {
  it('labels the saved link with a character that arrived after the first render', async () => {
    respond({ linkId: 'link-9' })

    const { result, rerender } = renderHook(
      ({ characters }: { characters: Character[] }) => useImageActions(image, characters),
      { initialProps: { characters: EMPTY } }
    )
    rerender({ characters: CAST })

    await act(async () => {
      await result.current.addToCharacterGallery('char-1')
    })

    expect(showSuccessToast).toHaveBeenCalledWith("Saved to Bertram's photo album")
    expect(result.current.characterGalleryLinks).toEqual([
      { characterId: 'char-1', characterName: 'Bertram', linkId: 'link-9' },
    ])
  })
})

describe('useImageActions — #260 (save an album picture by its link)', () => {
  function postedBody(): unknown {
    const call = mockFetch.mock.calls.find(([url]) => url === '/api/v1/photos')
    expect(call).toBeDefined()
    return JSON.parse(String((call![1] as RequestInit).body))
  }

  it('posts { linkId } for an image that has one', async () => {
    respond({ data: {} })
    const { result } = renderHook(() => useImageActions({ ...image, linkId: 'link-7' }, EMPTY))

    await act(async () => {
      await result.current.handleSaveToGallery()
    })

    expect(postedBody()).toEqual({ linkId: 'link-7' })
  })

  it('posts its id as the link for an image without a separate linkId (refactor 4.17)', async () => {
    // From 4.17 an image's id is its link id; an older `files.id` resolves
    // through the same field, so the client sends one shape.
    respond({ data: {} })
    const { result } = renderHook(() => useImageActions(image, EMPTY))

    await act(async () => {
      await result.current.handleSaveToGallery()
    })

    expect(postedBody()).toEqual({ linkId: 'img-1' })
  })

  it("set-as-avatar posts the image's linkId when it has one, not its id (refactor 4.17 Phase 5)", async () => {
    // An Avatar Roll with no link of its own: `id` is its row id, `linkId` its album copy.
    respond({ data: {} })
    const { result } = renderHook(() => useImageActions({ ...image, id: 'row-roll', linkId: 'link-album' }, EMPTY))

    await act(async () => {
      await result.current.setAsAvatar('CHARACTER' as never, 'char-1')
    })

    const call = mockFetch.mock.calls.find(([url]) => url === '/api/v1/characters/char-1?action=avatar')
    expect(call).toBeDefined()
    expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({ imageId: 'link-album' })
  })
})

describe('useImageActions — share', () => {
  afterEach(() => {
    delete window.quilltap
  })

  it('offers no share where nothing can share', () => {
    const { result } = renderHook(() => useImageActions(image, EMPTY))
    expect(result.current.canShare).toBe(false)
  })

  it("hands the shell the picture's URL under its filename, anchored to the pressed button", async () => {
    const share = jest.fn(async (_payload: QuilltapSharePayload) => ({ ok: true }))
    window.quilltap = { share } as unknown as NonNullable<Window['quilltap']>
    const button = document.createElement('button')
    button.getBoundingClientRect = () => ({ left: 40, bottom: 72 }) as DOMRect

    const { result } = renderHook(() => useImageActions(image, EMPTY))
    expect(result.current.canShare).toBe(true)

    await act(async () => {
      await result.current.handleShare(button)
    })

    expect(share).toHaveBeenCalledWith({
      title: 'conservatory.webp',
      files: [{ filename: 'conservatory.webp', url: '/files/conservatory.webp' }],
      anchor: { x: 40, y: 72 },
    })
  })
})
