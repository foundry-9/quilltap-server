/**
 * S13.P6: the Guide opens the page a help button asked for (openHelpTopic),
 * when it mounts with the request and whenever a new one arrives, the same
 * page included; Back from it returns to the category list.
 */

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'
import { HelpGuideTab } from '@/components/help-chat/HelpGuideTab'
import { useHelpChat } from '@/components/providers/help-chat-provider'
import { HELP_CATEGORIES } from '@/lib/help-guide/categories'

jest.mock('@tanstack/react-query', () => ({ useQuery: jest.fn() }))
jest.mock('@/components/providers/help-chat-provider', () => ({ useHelpChat: jest.fn() }))
jest.mock('@/components/workspace/useWorkspaceNavigate', () => ({ useWorkspaceNavigate: () => jest.fn() }))
jest.mock('@/components/help-chat/HelpGuideSearch', () => ({ HelpGuideSearch: () => <div /> }))
jest.mock('@/components/help-chat/HelpWelcomeCard', () => ({ HelpWelcomeCard: () => <div /> }))
jest.mock('@/components/help-chat/HelpCategorySection', () => ({
  HelpCategorySection: ({ label }: { label: string }) => <div>Category {label}</div>,
}))
jest.mock('@/components/help-chat/HelpTopicReader', () => ({
  HelpTopicReader: ({ documentId, categoryLabel, onBack }: { documentId: string; categoryLabel: string; onBack: () => void }) => (
    <div>
      <button type="button" onClick={onBack}>Back to {categoryLabel}</button>
      <p>Reading {documentId}</p>
    </div>
  ),
}))

type Request = { slug: string; nonce: number } | null

function helpChatWith(helpTopicRequest: Request) {
  jest.mocked(useHelpChat).mockReturnValue({ currentPageUrl: '/', helpTopicRequest } as unknown as ReturnType<typeof useHelpChat>)
}

const settingsCategory = HELP_CATEGORIES.find((c) => c.documents.includes('settings'))!.label

describe('HelpGuideTab and help page requests', () => {
  beforeEach(() => {
    jest.mocked(useQuery).mockReturnValue({ data: undefined, isPending: false } as unknown as ReturnType<typeof useQuery>)
    helpChatWith(null)
  })

  it('shows the category list when nothing was asked for', () => {
    render(<HelpGuideTab />)
    expect(screen.queryByText(/^Reading /)).toBeNull()
  })

  it('opens the requested page when it mounts with a request', () => {
    helpChatWith({ slug: 'settings', nonce: 1 })
    render(<HelpGuideTab />)
    expect(screen.getByText('Reading settings')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `Back to ${settingsCategory}` })).toBeInTheDocument()
  })

  it('labels Back "Guide" for a page no category lists', () => {
    const listed = new Set(HELP_CATEGORIES.flatMap((c) => c.documents))
    expect(listed.has('taboo')).toBe(false)
    helpChatWith({ slug: 'taboo', nonce: 1 })
    render(<HelpGuideTab />)
    expect(screen.getByRole('button', { name: 'Back to Guide' })).toBeInTheDocument()
  })

  it('opens the same page again on a new request after Back', () => {
    helpChatWith({ slug: 'settings', nonce: 1 })
    const { rerender } = render(<HelpGuideTab />)
    fireEvent.click(screen.getByRole('button', { name: `Back to ${settingsCategory}` }))
    expect(screen.queryByText('Reading settings')).toBeNull()

    // The request already seen does not reopen it...
    rerender(<HelpGuideTab />)
    expect(screen.queryByText('Reading settings')).toBeNull()

    // ...a new one for the same page does.
    helpChatWith({ slug: 'settings', nonce: 2 })
    rerender(<HelpGuideTab />)
    expect(screen.getByText('Reading settings')).toBeInTheDocument()
  })

  it('switches to another page while one is open', () => {
    helpChatWith({ slug: 'settings', nonce: 1 })
    const { rerender } = render(<HelpGuideTab />)
    helpChatWith({ slug: 'themes', nonce: 2 })
    rerender(<HelpGuideTab />)
    expect(screen.getByText('Reading themes')).toBeInTheDocument()
  })
})
