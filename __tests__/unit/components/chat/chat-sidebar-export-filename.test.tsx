/**
 * Regression for #366: the Organize section's Export button handed the
 * download helper a fallback file name of `chat_export.qtap`, but the export is
 * a SillyTavern JSONL transcript. The fallback (used only when the server's
 * Content-Disposition name is unavailable) now ends in `.jsonl`.
 */
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { ChatSidebar } from '@/components/chat/ChatSidebar'

const mockTriggerUrlDownload = jest.fn()

jest.mock('@/lib/download-utils', () => ({
  triggerUrlDownload: (...args: unknown[]) => mockTriggerUrlDownload(...args),
}))
jest.mock('@/hooks/useChatMentions', () => ({ useChatMentionList: () => [] }))
jest.mock('@/components/ui/icon', () => ({ Icon: () => null }))
jest.mock('@/components/chat/ChatScenarioControl', () => ({ ChatScenarioControl: () => null }))
jest.mock('@/components/chat/ChatConceptsNamed', () => ({ ChatConceptsNamed: () => null }))
// Mount only the Organize card; the other sections are not under test.
jest.mock('@/components/ui/CollapsibleCard', () => ({
  CollapsibleCard: ({ title, children }: { title: string; children: React.ReactNode }) =>
    title === 'Organize' ? <section>{children}</section> : null,
}))

describe('ChatSidebar Export fallback file name (#366)', () => {
  beforeEach(() => {
    mockTriggerUrlDownload.mockClear()
    localStorage.setItem('quilltap.chat-sidebar.collapsed', 'false')
  })

  it('exports the chat with a .jsonl fallback file name', () => {
    render(
      <ChatSidebar
        chatId="chat-1"
        participants={[]}
        turnState={{ spokenSinceUserTurn: [], currentTurnParticipantId: null, queue: [], lastSpeakerId: null } as never}
        turnSelectionResult={null}
        isGenerating={false}
        userParticipantId={null}
      />
    )
    fireEvent.click(screen.getByTitle('Export chat'))
    expect(mockTriggerUrlDownload).toHaveBeenCalledWith('/api/v1/chats/chat-1?action=export', 'chat_export.jsonl')
  })
})
