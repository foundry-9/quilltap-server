/**
 * #682 — the Salon's Generate Image dialog passed `dirty={false}`, so Escape or
 * the header close threw away a typed prompt and the ticked pictures at once.
 * It is now dirty while the prompt holds text or a picture is ticked: Escape
 * and the header close ask first; with nothing typed or ticked it closes at
 * once.
 */

import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import StandaloneGenerateImageDialog from '@/components/chat/StandaloneGenerateImageDialog'

let mockSelected: ReadonlySet<string> = new Set()

jest.mock('@/components/images/generator/use-generation-session', () => ({
  useGenerationSession: () => ({
    attempts: [],
    isRunning: false,
    generate: jest.fn(),
    selected: mockSelected,
    toggleSelected: jest.fn(),
    clearSelection: jest.fn(),
    chosenGroups: () => [],
  }),
}))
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

function renderDialog(onClose = jest.fn()) {
  render(
    <StandaloneGenerateImageDialog
      isOpen
      onClose={onClose}
      chatId="chat-1"
      participants={[{ id: 'a', type: 'CHARACTER', controlledBy: 'llm', status: 'active', character: { id: 'c-a', name: 'Mirabel' } }]}
    />,
  )
  return onClose
}

function pressEscape() {
  act(() => {
    fireEvent.keyDown(document.body, { key: 'Escape' })
  })
}

beforeEach(() => {
  mockSelected = new Set()
})

describe('StandaloneGenerateImageDialog dirty guard (#682)', () => {
  it('closes at once with an empty prompt and nothing ticked', () => {
    const onClose = renderDialog()
    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks before Escape throws a typed prompt away', async () => {
    const onClose = renderDialog()
    fireEvent.change(screen.getByLabelText('Image Prompt'), { target: { value: 'A lighthouse at dusk' } })
    pressEscape()

    const confirm = await screen.findByRole('alertdialog', {}, { timeout: 4000 })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Image Prompt')).toHaveValue('A lighthouse at dusk')
  })

  it('asks before the header close discards, and closes on Discard changes', async () => {
    const onClose = renderDialog()
    fireEvent.change(screen.getByLabelText('Image Prompt'), { target: { value: 'A lighthouse at dusk' } })
    const dialog = screen.getByRole('dialog')
    const headerClose = within(dialog).getAllByRole('button', { name: 'Close' }).find((b) => b.getAttribute('aria-label') === 'Close')!
    fireEvent.click(headerClose)

    const confirm = await screen.findByRole('alertdialog', {}, { timeout: 4000 })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 4000 })
  })

  it('treats a prompt of only spaces as nothing typed', () => {
    const onClose = renderDialog()
    fireEvent.change(screen.getByLabelText('Image Prompt'), { target: { value: '   ' } })
    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('asks before Escape drops ticked pictures, even with the prompt cleared', async () => {
    mockSelected = new Set(['img-1'])
    const onClose = renderDialog()
    pressEscape()
    await screen.findByRole('alertdialog', {}, { timeout: 4000 })
    expect(onClose).not.toHaveBeenCalled()
  })
})
