/**
 * #303: a failed new conversation is reported; New Chat ends a streaming reply.
 * S13.P6: a help page request (openHelpTopic) moves the dialog to the Guide,
 * again for the same page, without losing a question typed in Ask.
 * #708: deleting a past conversation asks first, from a control always drawn.
 */
import { act, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { HelpChatDialog } from '@/components/help-chat/HelpChatDialog'

const stopStreaming = jest.fn()
const setCurrentChatId = jest.fn()
let currentChatId: string | null = null
let mockHelpTopicRequest: { slug: string; nonce: number } | null = null
// The provider's kept Ask draft (#616), which outlives the dialog.
let mockAskDraft = ''
let mockStreaming = true
let mockReplyDone: () => void = () => {}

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
  useHelpChatStreaming: ({ onMessageComplete }: { onMessageComplete: () => void }) => ((mockReplyDone = onMessageComplete), {
    isStreaming: mockStreaming,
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
    mockStreaming = true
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

  describe('the caret when a reply ends (#807)', () => {
    /** Ends the reply; the messages are read again, slowly. Answers what lets that read come back. */
    async function endReply(): Promise<{ rest: () => Promise<void> }> {
      currentChatId = 'chat-1'
      const { rerender } = renderWithQuery(<><HelpChatDialog /><input aria-label="Elsewhere" /></>)
      const reads: Array<() => void> = []
      global.fetch = jest.fn(() => new Promise((resolve) => {
        reads.push(() => resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ messages: [], chat: {} }) }))
      })) as unknown as typeof fetch
      act(() => mockReplyDone())
      mockStreaming = false
      rerender(<><HelpChatDialog /><input aria-label="Elsewhere" /></>)
      return {
        rest: async () => {
          // Longer than the wait before the caret moves.
          await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
          expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled()
          for (let read = 0; read < 2; read++) await act(async () => { reads.splice(0).forEach((answer) => answer()) })
        },
      }
    }

    it('goes to the box once the box can take it, however long the messages took', async () => {
      const { rest } = await endReply()
      await rest()
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus())
    })

    it('stays with somebody typing elsewhere', async () => {
      const { rest } = await endReply()
      screen.getByRole('textbox', { name: 'Elsewhere' }).focus()
      await rest()
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
      expect(screen.getByRole('textbox', { name: 'Message' })).toBeEnabled()
      expect(screen.getByRole('textbox', { name: 'Elsewhere' })).toHaveFocus()
    })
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

  describe('deleting a past conversation (#708)', () => {
    const chat = { id: 'old-1', title: 'Exporting a story', updatedAt: '2026-12-01T00:00:00Z', messageCount: 4 }
    let deletes: string[]

    beforeEach(() => {
      deletes = []
      global.fetch = jest.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (init?.method === 'DELETE') {
          deletes.push(url)
          return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
        }
        const body = { chats: [chat] }
        return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) })
      }) as unknown as typeof fetch
    })

    it('draws the delete control without hover and asks before deleting', async () => {
      renderWithQuery(<HelpChatDialog />)
      const toggle = await screen.findByRole('button', { name: 'Delete conversation Exporting a story' })
      expect(toggle.className).not.toMatch(/opacity-0/)

      fireEvent.click(toggle)
      expect(deletes).toEqual([])
      const dialog = screen.getByRole('alertdialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete conversation' }))
      await waitFor(() => expect(deletes).toEqual(['/api/v1/help-chats/old-1']))
    })

    it('keeps the conversation on Cancel', async () => {
      renderWithQuery(<HelpChatDialog />)
      fireEvent.click(await screen.findByRole('button', { name: 'Delete conversation Exporting a story' }))
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(screen.getByText('Exporting a story')).toBeInTheDocument()
      expect(deletes).toEqual([])
    })
  })
})
