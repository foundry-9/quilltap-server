/**
 * Picking a persona the operator plays in the New Chat picker seated it as an
 * LLM character with a connection profile (#466). A user-controlled character
 * takes the empty operator's chair; with the chair already filled, or in an
 * autonomous room (no operator), it is seated as an LLM character.
 */

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { CharacterPickerPanel } from '@/components/new-chat/CharacterPickerPanel'
import type { Character, SelectedCharacter } from '@/components/new-chat/types'

const hero: Character = { id: 'c1', name: 'Captain Ostrander', controlledBy: 'llm' }
const wren: Character = { id: 'c2', name: 'Wren Ashdown', controlledBy: 'user' }
const pell: Character = { id: 'c3', name: 'Pell Marchetti', controlledBy: 'user' }

let selected: SelectedCharacter[] = []
let autonomous = false
const setSelectedCharacters = jest.fn()

jest.mock('@/components/new-chat/NewChatFormContext', () => ({
  useNewChatForm: () => ({
    characters: [hero, wren, pell],
    profiles: [{ id: 'p1', name: 'Profile', provider: 'ANTHROPIC', modelName: 'claude-haiku-5-5' }],
    selectedCharacters: selected,
    setSelectedCharacters,
    handleCastChanged: jest.fn(),
    creating: false,
    state: { autonomous: { enabled: autonomous } },
  }),
}))
jest.mock('@/hooks/useAvatarDisplay', () => ({ useAvatarDisplay: () => ({ style: 'CIRCULAR' }) }))
jest.mock('@/components/ui/icon', () => ({ Icon: () => null }))
jest.mock('@/components/ui/ProviderModelBadge', () => ({ ProviderModelBadge: () => null }))
jest.mock('@/components/subprompts', () => ({ SubpromptPicker: () => null }))

/** Click a roster row by name and return the cast the picker's updater produces. */
function pick(name: string): SelectedCharacter[] {
  render(<CharacterPickerPanel />)
  fireEvent.click(screen.getAllByText(name)[0])
  expect(setSelectedCharacters).toHaveBeenCalledTimes(1)
  const updater = setSelectedCharacters.mock.calls[0][0] as (prev: SelectedCharacter[]) => SelectedCharacter[]
  return updater(selected)
}

beforeEach(() => {
  setSelectedCharacters.mockReset()
  autonomous = false
  selected = [{ character: hero, connectionProfileId: 'p1', controlledBy: 'llm' }]
})

describe('CharacterPickerPanel — seating a persona (#466)', () => {
  it('seats a user-controlled character in the empty operator chair, with no profile', () => {
    const next = pick('Wren Ashdown')
    expect(next[1]).toMatchObject({ character: wren, controlledBy: 'user', connectionProfileId: '' })
  })

  it('seats a user-controlled character as an LLM character when the chair is filled', () => {
    selected = [...selected, { character: wren, connectionProfileId: '', controlledBy: 'user' }]
    const next = pick('Pell Marchetti')
    expect(next[2]).toMatchObject({ character: pell, controlledBy: 'llm', connectionProfileId: 'p1' })
  })

  it('seats a user-controlled character as an LLM character in an autonomous room', () => {
    autonomous = true
    const next = pick('Wren Ashdown')
    expect(next[1]).toMatchObject({ character: wren, controlledBy: 'llm', connectionProfileId: 'p1' })
  })

  it('seats an LLM character as an LLM character', () => {
    selected = []
    const next = pick('Captain Ostrander')
    expect(next[0]).toMatchObject({ character: hero, controlledBy: 'llm', connectionProfileId: 'p1' })
  })
})
