/**
 * ProfileList order: profiles with the same sort index fall back to title
 * order, ignoring capitals and a leading "The".
 */

import React from 'react'
import { render, screen } from '@testing-library/react'
import { ProfileList } from '@/components/settings/connection-profiles/ProfileList'

jest.mock('@/components/settings/connection-profiles/ProfileCard', () => ({
  ProfileCard: ({ profile }: { profile: { name: string } }) => <div data-testid="profile-card">{profile.name}</div>,
}))

const profile = (id: string, name: string) => ({ id, name, sortIndex: 0 })

describe('ProfileList', () => {
  it('files a leading "The" under its next word', () => {
    render(
      <ProfileList
        profiles={[profile('a', 'Zephyr'), profile('b', 'The Brass Lantern'), profile('c', 'Aether')] as never}
        cheapDefaultProfileId={null}
        deleteConfirming={null}
        isDeleting={false}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onDeleteConfirmChange={jest.fn()}
        onAddClick={jest.fn()}
      />,
    )

    expect(screen.getAllByTestId('profile-card').map((el) => el.textContent)).toEqual([
      'Aether',
      'The Brass Lantern',
      'Zephyr',
    ])
  })
})
