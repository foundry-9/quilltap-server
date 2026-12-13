/**
 * #632 — the Generate Image dialog offers only the seats still in the chat,
 * and its `{{me}}` button names the seat the server expands `{{me}}` to
 * (`userSeatOf`, the rule the image-profile route uses).
 */

import React from 'react'
import { render, screen } from '@testing-library/react'
import StandaloneGenerateImageDialog from '@/components/chat/StandaloneGenerateImageDialog'
import { userSeatOf } from '@/lib/schemas/chat.types'

jest.mock('@/components/images/generate-image', () => ({
  insertAtCursor: jest.fn(),
  requestImageGeneration: jest.fn(),
  readGenerateProgress: jest.fn(),
  generationFailureOf: jest.fn(),
}))
// The shared generator's profile list and options panel are server state; neither is under test here.
jest.mock('@/lib/hooks/use-profiles', () => ({ useImageProfilesQuery: () => ({ data: [] }) }))
jest.mock('@/components/images/generator/GenerationOptionsPanel', () => ({ GenerationOptionsPanel: () => null }))
jest.mock('@/components/image-profiles/ImageProfilePicker', () => ({ ImageProfilePicker: () => null }))
jest.mock('@/components/chat/useEntitySearch', () => ({
  useEntitySearch: () => ({
    isDropdownOpen: false,
    setIsDropdownOpen: jest.fn(),
    searchTerm: '',
    setSearchTerm: jest.fn(),
    filteredEntities: [],
    handleEntitySelect: jest.fn(),
    dropdownRef: { current: null },
  }),
}))
jest.mock('@/components/chat/EntitySearchDropdown', () => ({ EntitySearchDropdown: () => null }))

type Seat = {
  id: string
  type: 'CHARACTER'
  controlledBy: 'llm' | 'user'
  status: 'active' | 'silent' | 'absent' | 'removed'
  character: { id: string; name: string }
}

const seat = (id: string, name: string, controlledBy: 'llm' | 'user', status: Seat['status'] = 'active'): Seat => ({
  id,
  type: 'CHARACTER',
  controlledBy,
  status,
  character: { id: `c-${id}`, name },
})

function renderDialog(participants: Seat[], impersonatingParticipantIds?: string[]) {
  return render(
    <StandaloneGenerateImageDialog
      isOpen
      onClose={jest.fn()}
      chatId="chat-1"
      participants={participants}
      impersonatingParticipantIds={impersonatingParticipantIds}
    />,
  )
}

describe('StandaloneGenerateImageDialog seats (#632)', () => {
  it('does not offer a removed character', () => {
    renderDialog([seat('a', 'Mirabel', 'llm'), seat('b', 'Thaddeus', 'llm', 'removed'), seat('u', 'Pip', 'user')])
    expect(screen.getByText('{{Mirabel}}')).toBeInTheDocument()
    expect(screen.queryByText('Thaddeus')).toBeNull()
  })

  it('names no removed user seat on {{me}}, but the impersonated seat the server uses', () => {
    renderDialog([seat('u', 'Pip', 'user', 'removed'), seat('a', 'Mirabel', 'llm'), seat('b', 'Odile', 'llm')], ['b'])
    const me = screen.getByText('{{me}}').closest('button') as HTMLElement
    expect(me).toHaveTextContent('Odile')
    expect(screen.queryByText('Pip')).toBeNull()
    expect(screen.queryByText('{{Odile}}')).toBeNull()
    expect(screen.getByText('{{Mirabel}}')).toBeInTheDocument()
  })

  it('shows no {{me}} button when the user has no seat left', () => {
    renderDialog([seat('u', 'Pip', 'user', 'removed'), seat('a', 'Mirabel', 'llm')])
    expect(screen.queryByText('{{me}}')).toBeNull()
  })
})

describe('userSeatOf (#632)', () => {
  it('takes the first present owned seat, then a present impersonated one', () => {
    expect(userSeatOf([seat('u', 'Pip', 'user'), seat('a', 'Mirabel', 'llm')], ['a'])?.id).toBe('u')
    expect(userSeatOf([seat('u', 'Pip', 'user', 'removed'), seat('a', 'Mirabel', 'llm')], ['a'])?.id).toBe('a')
    expect(userSeatOf([seat('u', 'Pip', 'user', 'absent'), seat('a', 'Mirabel', 'llm', 'removed')], ['a'])).toBeUndefined()
    expect(userSeatOf([seat('u', 'Pip', 'user', 'silent')])?.id).toBe('u')
  })
})
