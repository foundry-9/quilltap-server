/**
 * The shared full-screen picture frame's own Share button
 * (`components/images/FullScreenImageViewer`): hidden where nothing can
 * share, shown under the shell beside the caller's actions, hidden again
 * while the picture is missing, and sent the picture's `src` and `filename`
 * with the button's position.
 */

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FullScreenImageViewer } from '@/components/images/FullScreenImageViewer'

jest.mock('@/lib/toast', () => ({ showErrorToast: jest.fn(), showInfoToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('@/components/images/DeletedImagePlaceholder', () => ({
  __esModule: true,
  default: () => <div data-testid="missing-picture" />,
}))

function renderViewer(onClose = jest.fn()) {
  return render(
    <FullScreenImageViewer
      isOpen
      onClose={onClose}
      src="/api/v1/files/file-1"
      alt="The conservatory at dusk"
      imageId="file-1"
      filename="conservatory.webp"
      actions={[{ icon: 'download', label: 'Download', onClick: jest.fn() }]}
    />,
  )
}

afterEach(() => {
  delete window.quilltap
})

describe('FullScreenImageViewer — Share', () => {
  it('shows no Share button where nothing can share', () => {
    renderViewer()
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
  })

  it('shares the picture through the shell without closing the viewer', async () => {
    const share = jest.fn(async (_payload: QuilltapSharePayload) => ({ ok: true }))
    window.quilltap = { share } as unknown as NonNullable<Window['quilltap']>
    const onClose = jest.fn()
    renderViewer(onClose)

    const button = screen.getByRole('button', { name: 'Share' })
    button.getBoundingClientRect = () => ({ left: 900, bottom: 56 }) as DOMRect
    fireEvent.click(button)

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(share).toHaveBeenCalledWith({
      title: 'The conservatory at dusk',
      files: [{ filename: 'conservatory.webp', url: '/api/v1/files/file-1' }],
      anchor: { x: 900, y: 56 },
    })
    // The overlay closes on a click that reaches it; Share must not let one through.
    expect(onClose).not.toHaveBeenCalled()
  })

  it('hides Share, with the other actions, while the picture is missing', () => {
    window.quilltap = { share: jest.fn() } as unknown as NonNullable<Window['quilltap']>
    renderViewer()
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument()

    fireEvent.error(screen.getByAltText('The conservatory at dusk'))

    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull()
  })
})
