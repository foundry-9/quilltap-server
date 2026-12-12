/**
 * #303: a failed new conversation is reported; New Chat ends a streaming reply.
 * S13.P6: a help page request (openHelpTopic) moves the dialog to the Guide,
 * again for the same page, without losing a question typed in Ask.
 */
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { HelpChatDialog } from '@/components/help-chat/HelpChatDialog'

const stopStreaming = jest.fn()
const setCurrentChatId = jest.fn()
let currentChatId: string | null = null
let mockHelpTopicRequest: { slug: string; nonce: number } | null = null
// The provider's kept Ask draft (#616), which outlives the dialog.
let mockAskDraft = ''

jest.mock('@/components/providers/help-chat-provider', () => ({
  useHelpChat: () => ({
    isOpen: true,
    closeHelpChat: jest.fn(),
    currentChatId,
    setCurrentChatId,
    eligibleCharacters: [{ id: 'c1', name: 'Ada', hasToolCapableProfile: true }],
    selectedCharacterIds: ['c1'],
    toggleCharacter: jest.fn(),
    currentPageUrl: '/',
    helpTopicRequest: mockHelpTopicRequest,
    getAskDraft: () => mockAskDraft,
    setAskDraft: (text: string) => { mockAskDraft = text },
  }),
}))
jest.mock('@/components/workspace/useWorkspaceNavigate', () => ({ useWorkspaceNavigate: () => jest.fn() }))
jest.mock('@/components/ui/FloatingDialog', () => ({
  FloatingDialog: ({ children, headerActions }: { children: React.ReactNode; headerActions?: React.ReactNode }) => (
    <div>{headerActions}{children}</div>
  ),
}))
jest.mock('@/components/help-chat/hooks/useHelpChatStreaming', () => ({
  useHelpChatStreaming: () => ({
    isStreaming: true,
    streamingContent: 'half an answer',
    streamingParticipantId: null,
    streamingNavigationLinks: [],
    suggestedLinks: [],
    isExecutingTools: false,
    error: null,
    sendMessage: jest.fn(),
    stopStreaming,
  }),
}))
jest.mock('@/components/help-chat/HelpChatMessageList', () => ({ HelpChatMessageList: () => <div /> }))
jest.mock('@/components/help-chat/HelpGuideTab', () => ({ HelpGuideTab: () => <div>The Guide</div> }))
jest.mock('@/components/help-chat/HelpEntityPicker', () => ({
  HelpEntityPicker: () => <div />,
  hasParamSegments: () => false,
}))

describe('HelpChatDialog', () => {
  beforeEach(() => {
    stopStreaming.mockClear()
    currentChatId = null
    mockHelpTopicRequest = null
    mockAskDraft = ''
    sessionStorage.setItem('quilltap:help-tab', 'ask')
    global.fetch = jest.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'Boom from server' }) })
      }
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ chats: [] }), text: async () => '{"chats":[]}' })
    }) as unknown as typeof fetch
  })

  it('shows an error and returns the question when creation fails', async () => {
    renderWithQuery(<HelpChatDialog />)
    const box = await screen.findByPlaceholderText('What would you like help with?')
    fireEvent.change(box, { target: { value: 'How do I export?' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(await screen.findByText('Boom from server')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByPlaceholderText('What would you like help with?')).toHaveValue('How do I export?'),
    )
  })

  it('stops the stream when New Chat is clicked', async () => {
    currentChatId = 'chat-1'
    renderWithQuery(<HelpChatDialog />)
    const btn = await screen.findByRole('button', { name: /new help chat/i })
    fireEvent.click(btn)
    expect(stopStreaming).toHaveBeenCalled()
  })

  it('moves to the Guide on a page request and keeps the question typed in Ask', async () => {
    const { rerender } = renderWithQuery(<HelpChatDialog />)
    const tabs = screen.getByRole('tablist', { name: 'Help tabs' })
    const box = await screen.findByPlaceholderText('What would you like help with?')
    fireEvent.change(box, { target: { value: 'Where do keys go?' } })

    mockHelpTopicRequest = { slug: 'api-keys-settings', nonce: 1 }
    rerender(<HelpChatDialog />)
    expect(within(tabs).getByRole('tab', { name: 'Guide' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Guide' })).toHaveTextContent('The Guide')

    fireEvent.click(within(tabs).getByRole('tab', { name: 'Ask' }))
    expect(screen.getByPlaceholderText('What would you like help with?')).toHaveValue('Where do keys go?')
  })

  it('moves to the Guide again when the same page is asked for twice', () => {
    const { rerender } = renderWithQuery(<HelpChatDialog />)
    const tabs = screen.getByRole('tablist', { name: 'Help tabs' })
    mockHelpTopicRequest = { slug: 'settings', nonce: 1 }
    rerender(<HelpChatDialog />)
    fireEvent.click(within(tabs).getByRole('tab', { name: 'Ask' }))
    expect(within(tabs).getByRole('tab', { name: 'Ask' })).toHaveAttribute('aria-selected', 'true')

    // Re-rendering with the request already seen changes nothing...
    rerender(<HelpChatDialog />)
    expect(within(tabs).getByRole('tab', { name: 'Ask' })).toHaveAttribute('aria-selected', 'true')

    // ...a new request for the same page does.
    mockHelpTopicRequest = { slug: 'settings', nonce: 2 }
    rerender(<HelpChatDialog />)
    expect(within(tabs).getByRole('tab', { name: 'Guide' })).toHaveAttribute('aria-selected', 'true')
  })

  describe('the unsent question survives closing the window (#616)', () => {
    it('restores the text typed in Ask when the dialog is opened again', async () => {
      const first = renderWithQuery(<HelpChatDialog />)
      const box = await screen.findByPlaceholderText('What would you like help with?')
      fireEvent.change(box, { target: { value: 'How do I add a theme?' } })
      first.unmount()

      renderWithQuery(<HelpChatDialog />)
      expect(await screen.findByPlaceholderText('What would you like help with?')).toHaveValue('How do I add a theme?')
    })

    it('keeps the question handed back after a failed send', async () => {
      const first = renderWithQuery(<HelpChatDialog />)
      const box = await screen.findByPlaceholderText('What would you like help with?')
      fireEvent.change(box, { target: { value: 'How do I export?' } })
      fireEvent.keyDown(box, { key: 'Enter' })
      expect(await screen.findByText('Boom from server')).toBeInTheDocument()
      first.unmount()

      renderWithQuery(<HelpChatDialog />)
      expect(await screen.findByPlaceholderText('What would you like help with?')).toHaveValue('How do I export?')
    })
  })
})
