/**
 * The Generate Image page is not in a chat, so `{{me}}` and `{{char}}` would
 * resolve to nobody there: the page offers no buttons for them, only the
 * character search that inserts a character by name (#631).
 */

import React from 'react'
import { render, screen } from '@testing-library/react'

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))
jest.mock('@/components/image-profiles/ImageProfilePicker', () => ({
  ImageProfilePicker: () => <div>image profile picker</div>,
}))
jest.mock('@/components/layout/PageTitle', () => ({
  PageTitle: () => <h1>Generate Image</h1>,
}))
jest.mock('@/components/chat/ImageModal', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/chat/useEntitySearch', () => ({
  useEntitySearch: () => ({
    handleEntitySelect: jest.fn(),
    filteredEntities: [],
    searchTerm: '',
    setSearchTerm: jest.fn(),
    isDropdownOpen: false,
    setIsDropdownOpen: jest.fn(),
    dropdownRef: { current: null },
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

import { GenerateImageView } from '@/app/generate-image/GenerateImageView'

describe('Generate Image page placeholders', () => {
  it('offers the character search but no {{me}} or {{char}} button', () => {
    render(<GenerateImageView />)

    // The shared generator's character search, as the Salon's dialog has it (#593).
    expect(screen.getByRole('button', { name: /Other Characters/ })).toBeInTheDocument()
    expect(screen.queryByText('{{me}}')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^me$/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^char$/ })).not.toBeInTheDocument()
    expect(screen.queryByTitle(/\{\{me\}\}|\{\{char\}\}/)).not.toBeInTheDocument()
  })
})
