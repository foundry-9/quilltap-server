/**
 * The rail's profile button shows the user's picture, and falls back to the
 * placeholder icon when that picture fails to load (a stored file that no
 * longer exists answers 404, which would otherwise draw a broken image).
 */

import React from 'react'
import { fireEvent, render } from '@testing-library/react'
import { ProfileMenu } from '@/components/layout/left-sidebar/profile-menu'
import { useSession } from '@/components/providers/session-provider'

jest.mock('@/components/providers/session-provider', () => ({ useSession: jest.fn() }))
jest.mock('@/components/layout/left-sidebar/nav-rail-context', () => ({
  useNavRail: () => ({ openMenu: null, toggleFlyout: jest.fn(), openFlyout: jest.fn() }),
}))
jest.mock('@/components/ui/icon', () => ({
  Icon: ({ name }: { name: string }) => <span data-testid={`icon-${name}`} />,
}))

const mockUseSession = useSession as jest.Mock

function withImage(image: string | null) {
  mockUseSession.mockReturnValue({ data: { user: { name: 'Specimen', image } } })
}

describe('ProfileMenu avatar', () => {
  it('shows the profile picture when it loads', () => {
    withImage('/api/v1/files/good')
    const { container, queryByTestId } = render(<ProfileMenu />)
    expect(container.querySelector('img')).toHaveAttribute('src', '/api/v1/files/good')
    expect(queryByTestId('icon-profile')).toBeNull()
  })

  it('falls back to the placeholder icon when the picture fails to load', () => {
    withImage('/api/v1/files/gone')
    const { container, getByTestId } = render(<ProfileMenu />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
    expect(getByTestId('icon-profile')).toBeInTheDocument()
  })

  it('tries again when the picture changes', () => {
    withImage('/api/v1/files/gone')
    const { container, rerender } = render(<ProfileMenu />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()

    withImage('/api/v1/files/new')
    rerender(<ProfileMenu />)
    expect(container.querySelector('img')).toHaveAttribute('src', '/api/v1/files/new')
  })

  it('shows the placeholder when there is no picture', () => {
    withImage(null)
    const { container, getByTestId } = render(<ProfileMenu />)
    expect(container.querySelector('img')).toBeNull()
    expect(getByTestId('icon-profile')).toBeInTheDocument()
  })
})
