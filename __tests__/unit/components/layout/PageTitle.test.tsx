/**
 * S13.P6: a page heading whose label-table row names a help page has a help
 * button beside the `<h1>` (not inside it, so the heading's accessible name
 * stays the label), and the button opens that page through openHelpTopic.
 */

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { PageTitle } from '@/components/layout/PageTitle'
import { useHelpChatOptional } from '@/components/providers/help-chat-provider'
import { DEFAULT_TAB_META } from '@/lib/workspace/tab-meta'

jest.mock('@/components/providers/help-chat-provider', () => ({ useHelpChatOptional: jest.fn() }))
jest.mock('@/components/ui/icon', () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

const mockOpenHelpTopic = jest.fn()

describe('PageTitle help button', () => {
  beforeEach(() => {
    mockOpenHelpTopic.mockReset()
    jest.mocked(useHelpChatOptional).mockReturnValue({
      openHelpTopic: mockOpenHelpTopic,
    } as unknown as ReturnType<typeof useHelpChatOptional>)
  })

  it('draws the button beside the heading and opens the row\'s help page', () => {
    render(<PageTitle kind="settings" className="qt-heading-1" />)
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveAccessibleName('Settings · The Foundry')
    const button = screen.getByRole('button', { name: 'Help: Settings' })
    expect(heading).not.toContainElement(button)
    expect(button).toHaveClass('qt-button-icon', 'qt-button-ghost')
    expect(button.querySelector('[data-icon="help"]')).not.toBeNull()

    fireEvent.click(button)
    expect(mockOpenHelpTopic).toHaveBeenCalledWith('settings')
  })

  it('draws no button for a row with no help page', () => {
    expect(DEFAULT_TAB_META['generate-image'].help).toBeUndefined()
    render(<PageTitle kind="generate-image" className="qt-heading-2" />)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Generate Image')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('draws no button outside the help provider', () => {
    jest.mocked(useHelpChatOptional).mockReturnValue(null)
    render(<PageTitle kind="aurora" className="qt-page-title" />)
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName('Characters · Aurora')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
