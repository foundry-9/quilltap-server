/**
 * The Salon's Generate Image dialog as a session (#593, #595): it stays open
 * across tries, every attempt stays in its log — a failed one with its stage,
 * its kind in plain words and the provider's own message — and the pictures
 * ticked are handed over by the attempt they came from, with the prompt that
 * was actually sent. Every name and id here is invented.
 */

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import StandaloneGenerateImageDialog from '@/components/chat/StandaloneGenerateImageDialog'
import { requestImageGeneration, readGenerateProgress, generationFailureOf } from '@/components/images/generate-image'

const PROFILE = { id: 'prof-lens', name: 'Brass Lens', provider: 'OPENAI', modelName: 'img-a', isDefault: true, parameters: { quality: 'standard' } }

jest.mock('@/components/images/generate-image', () => ({
  insertAtCursor: jest.fn(),
  requestImageGeneration: jest.fn(),
  readGenerateProgress: jest.fn(),
  generationFailureOf: jest.fn(),
}))
jest.mock('@/lib/hooks/use-profiles', () => ({
  useImageProfilesQuery: () => ({ data: [{ id: 'prof-lens', name: 'Brass Lens', provider: 'OPENAI', modelName: 'img-a', isDefault: true, parameters: { quality: 'standard' } }] }),
}))
jest.mock('@/components/image-profiles/ImageProfilePicker', () => {
  const { useEffect } = jest.requireActual('react')
  return {
    ImageProfilePicker: ({ onChange }: { onChange: (id: string) => void }) => {
      useEffect(() => { onChange('prof-lens') }, [onChange])
      return null
    },
  }
})
jest.mock('@/components/images/generator/GenerationOptionsPanel', () => ({
  GenerationOptionsPanel: ({ onOverridesChange }: { onOverridesChange: (o: Record<string, unknown>) => void }) => (
    <button type="button" onClick={() => onOverridesChange({ quality: 'hd' })}>Use hd</button>
  ),
}))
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
jest.mock('@/components/chat/ImageModal', () => ({ __esModule: true, default: () => null }))

const PICTURES = [
  { id: 'link-1', filename: 'one.webp', filepath: '/api/v1/files/link-1', mimeType: 'image/webp' },
  { id: 'link-2', filename: 'two.webp', filepath: '/api/v1/files/link-2', mimeType: 'image/webp' },
]
const FAILURE = {
  stage: 'painting',
  kind: 'timeout',
  summary: 'The provider did not answer in time.',
  detail: 'Request timed out.',
  durationMs: 33_000,
  profilesTried: 1,
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(readGenerateProgress).mockImplementation(async (_id, _signal, onEvent) => {
    onEvent({ kind: 'stage', stage: 'painting', label: 'Waiting on the provider', ts: Date.now() })
  })
  jest.mocked(generationFailureOf).mockImplementation((error) => (error as { failure?: unknown })?.failure as never ?? null)
  jest.mocked(requestImageGeneration)
    .mockRejectedValueOnce(Object.assign(new Error('Request failed'), { failure: FAILURE }))
    .mockResolvedValueOnce({
      success: true,
      data: PICTURES,
      expandedPrompt: 'Two figures at a lit window, seen from the garden at dusk',
      metadata: { provider: 'OPENAI', model: 'img-a', profileName: 'Brass Lens', durationMs: 4200 },
    })
})

function renderDialog(onImagesKept = jest.fn(), onClose = jest.fn()) {
  render(
    <StandaloneGenerateImageDialog
      isOpen
      onClose={onClose}
      chatId="chat-glasshouse"
      participants={[]}
      onImagesKept={onImagesKept}
    />,
  )
  return { onImagesKept, onClose }
}

describe('the Generate Image dialog as a session', () => {
  it('keeps a failed attempt\'s record, generates again without closing, and hands over the ticked pictures', async () => {
    const { onImagesKept, onClose } = renderDialog()

    fireEvent.change(screen.getByLabelText('Image Prompt'), { target: { value: 'the two of them at the window' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use hd' }))
    fireEvent.click(await screen.findByRole('button', { name: /Generate Image/ }))

    // The failed attempt says where, what and in the provider's words.
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Failed while waiting on the provider: The provider did not answer in time.')
    expect(alert).toHaveTextContent('The provider said: Request timed out.')
    expect(onClose).not.toHaveBeenCalled()

    const [profileId, firstInput] = jest.mocked(requestImageGeneration).mock.calls[0]
    expect(profileId).toBe('prof-lens')
    expect(firstInput).toMatchObject({
      prompt: 'the two of them at the window',
      count: 1,
      chatId: 'chat-glasshouse',
      parameters: { quality: 'hd' },
      fileForChat: false,
      useScene: false,
    })
    // The stage reader is keyed by the same id the POST carries.
    expect(jest.mocked(readGenerateProgress).mock.calls[0][0]).toBe(firstInput.progressId)

    // Again, from the scene this time.
    fireEvent.click(screen.getByRole('checkbox', { name: /Use the scene/ }))
    fireEvent.click(screen.getByRole('button', { name: /Generate Again/ }))
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: 'Keep this picture' })).toHaveLength(2))
    expect(jest.mocked(requestImageGeneration).mock.calls[1][1]).toMatchObject({ useScene: true })

    // Both attempts stay in the log, newest first.
    const entries = screen.getAllByTestId('generation-attempt')
    expect(entries.map((e) => e.getAttribute('data-status'))).toEqual(['succeeded', 'failed'])
    expect(within(entries[0]).getByText('The prompt crafted from the scene')).toBeInTheDocument()

    const attach = screen.getByRole('button', { name: /Attach Chosen/ })
    expect(attach).toBeDisabled()
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Keep this picture' })[1])
    expect(screen.getByText('1 picture chosen')).toBeInTheDocument()
    fireEvent.click(attach)

    expect(onImagesKept).toHaveBeenCalledWith([
      { prompt: 'Two figures at a lit window, seen from the garden at dusk', images: [PICTURES[1]] },
    ])
    expect(onClose).toHaveBeenCalled()
  })

  it('closing keeps nothing for the chat', async () => {
    const { onImagesKept, onClose } = renderDialog()
    // The footer's Close (the header has an icon button of the same name).
    const footerClose = screen.getAllByRole('button', { name: 'Close' }).find((b) => b.textContent === 'Close')!
    fireEvent.click(footerClose)
    expect(onClose).toHaveBeenCalled()
    expect(onImagesKept).not.toHaveBeenCalled()
  })
})
