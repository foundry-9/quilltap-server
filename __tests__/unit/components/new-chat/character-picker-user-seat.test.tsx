/**
 * Picking a persona the operator plays in the New Chat picker seated it as an
 * LLM character with a connection profile (#466). In *Chat as* mode a
 * "You play this character" character arrives ticked, however many seats are
 * already played (#671); in an autonomous room it is seated as an LLM
 * character. A played seat shows who plays it, with no AI controls, and the
 * mode card under Select Characters ticks and unticks seats and switches mode.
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
const setSeatPlayed = jest.fn()
const setAutonomousEnabled = jest.fn()

jest.mock('@/components/new-chat/NewChatFormContext', () => ({
  useNewChatForm: () => ({
    characters: [hero, wren, pell],
    profiles: [{ id: 'p1', name: 'Profile', provider: 'ANTHROPIC', modelName: 'claude-haiku-5-5' }],
    selectedCharacters: selected,
    setSelectedCharacters,
    setSeatPlayed,
    setAutonomousEnabled,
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
  setSeatPlayed.mockReset()
  setAutonomousEnabled.mockReset()
  autonomous = false
  selected = [{ character: hero, connectionProfileId: 'p1', controlledBy: 'llm' }]
})

describe('CharacterPickerPanel — seating a persona (#466)', () => {
  it('seats a user-controlled character in the empty operator chair, with no profile', () => {
    const next = pick('Wren Ashdown')
    expect(next[1]).toMatchObject({ character: wren, controlledBy: 'user', connectionProfileId: '' })
  })

  it('seats a second user-controlled character ticked as well', () => {
    selected = [...selected, { character: wren, connectionProfileId: '', controlledBy: 'user' }]
    const next = pick('Pell Marchetti')
    expect(next[2]).toMatchObject({ character: pell, controlledBy: 'user', connectionProfileId: '' })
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

describe('CharacterPickerPanel — played seats and the mode card (#671)', () => {
  const played = { character: wren, connectionProfileId: '', controlledBy: 'user' as const }

  it('shows a played seat as the operator\'s, with no connection profile control', () => {
    selected = [selected[0], played]
    render(<CharacterPickerPanel />)
    expect(screen.getAllByTestId('new-chat-played-seat')).toHaveLength(1)
    expect(screen.getAllByRole('combobox', { name: 'Connection Profile' })).toHaveLength(1)
    expect(screen.queryByRole('option', { name: /Play As/i })).not.toBeInTheDocument()
  })

  it('ticks the played seats under Chat as, and hands a tick to setSeatPlayed', () => {
    selected = [selected[0], played]
    render(<CharacterPickerPanel />)
    const card = screen.getByTestId('new-chat-mode-card')
    expect(screen.getByRole('radio', { name: /Chat as/ })).toBeChecked()
    const wrenBox = screen.getByRole('checkbox', { name: 'Wren Ashdown' })
    const heroBox = screen.getByRole('checkbox', { name: 'Captain Ostrander' })
    expect(wrenBox).toBeChecked()
    expect(heroBox).not.toBeChecked()
    expect(card).toContainElement(heroBox)
    fireEvent.click(heroBox)
    expect(setSeatPlayed).toHaveBeenCalledWith('c1', true)
    fireEvent.click(wrenBox)
    expect(setSeatPlayed).toHaveBeenCalledWith('c2', false)
  })

  it('switches to an autonomous room, where no ticks are offered', () => {
    render(<CharacterPickerPanel />)
    fireEvent.click(screen.getByRole('radio', { name: /Autonomous room/ }))
    expect(setAutonomousEnabled).toHaveBeenCalledWith(true)
  })

  it('offers no ticks in autonomous mode', () => {
    autonomous = true
    render(<CharacterPickerPanel />)
    expect(screen.getByRole('radio', { name: /Autonomous room/ })).toBeChecked()
    expect(screen.queryByRole('checkbox', { name: 'Captain Ostrander' })).not.toBeInTheDocument()
  })

  it('hints at picking characters while the cast is empty', () => {
    selected = []
    render(<CharacterPickerPanel />)
    expect(screen.getByTestId('new-chat-mode-empty-cast')).toBeInTheDocument()
  })
})
