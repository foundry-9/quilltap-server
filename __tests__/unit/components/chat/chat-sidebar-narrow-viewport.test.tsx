/**
 * The chat sidebar on a narrow viewport (workspace-navigation spec §5.5,
 * "Side panels"): no participant strip is drawn; the sidebar opens only as the
 * overlay, over the whole pane, from the Salon's Participants button, whose
 * state it is handed. Escape and a press outside close it through that state;
 * a press on the button itself is left to the button's own toggle.
 */
import { ChatSidebar } from '@/components/chat/ChatSidebar'
import { OVERLAY_TOGGLE_ATTRIBUTE } from '@/components/chat/sidebar-overlay-dismiss'
import { useChatMentionList } from '@/hooks/useChatMentions'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { useApiKeysQuery, useImageProfilesQuery, useRoleplayTemplatesQuery } from '@/lib/hooks/use-profiles'
import { usePatchChat } from '@/lib/hooks/use-patch-chat'
import { CollapsibleCard } from '@/components/ui/CollapsibleCard'

import React from 'react'
import { fireEvent, render } from '@testing-library/react'

jest.mock('@/hooks/useChatMentions', () => ({ useChatMentionList: jest.fn() }))
jest.mock('@/components/ui/icon', () => ({ Icon: () => null }))
jest.mock('@/components/chat/ChatScenarioControl', () => ({ ChatScenarioControl: () => null }))
jest.mock('@/components/chat/ChatConceptsNamed', () => ({ ChatConceptsNamed: () => null }))
jest.mock('@/hooks/useChatSettingsQuery', () => ({ useChatSettingsQuery: jest.fn() }))
jest.mock('@/lib/hooks/use-profiles', () => ({
  useApiKeysQuery: jest.fn(),
  useImageProfilesQuery: jest.fn(),
  useRoleplayTemplatesQuery: jest.fn(),
}))
jest.mock('@/lib/hooks/use-patch-chat', () => ({ usePatchChat: jest.fn() }))
// The accordion's sections are not under test.
jest.mock('@/components/ui/CollapsibleCard', () => ({ CollapsibleCard: jest.fn() }))

const baseProps = {
  chatId: 'chat-1',
  participants: [],
  turnState: { spokenSinceUserTurn: [], currentTurnParticipantId: null, queue: [], lastSpeakerId: null } as never,
  turnSelectionResult: null,
  isGenerating: false,
  userParticipantId: null,
}

describe('ChatSidebar on a narrow viewport', () => {
  beforeEach(() => {
    jest.mocked(useChatMentionList).mockReturnValue([])
    jest.mocked(useChatSettingsQuery).mockReturnValue({ data: undefined } as never)
    jest.mocked(useApiKeysQuery).mockReturnValue({ data: [] } as never)
    jest.mocked(useImageProfilesQuery).mockReturnValue({ data: [] } as never)
    jest.mocked(useRoleplayTemplatesQuery).mockReturnValue({ data: [] } as never)
    jest.mocked(usePatchChat).mockReturnValue({ patch: jest.fn(), update: jest.fn(), isSaving: () => false } as never)
    jest.mocked(CollapsibleCard).mockImplementation(() => null as unknown as React.JSX.Element)
    // A wide-screen preference for the expanded sidebar must not leak in.
    localStorage.setItem('quilltap.chat-sidebar.collapsed', 'false')
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('draws no strip and no panel while closed', () => {
    const { container } = render(<ChatSidebar {...baseProps} narrowViewport={{ open: false, onOpenChange: jest.fn() }} />)

    expect(container.querySelector('.qt-chat-sidebar-collapsed')).toBeNull()
    expect(container.querySelector('.qt-chat-sidebar')).toBeNull()
  })

  it('opens as the overlay, at the pane\'s width rather than its saved width', () => {
    localStorage.setItem('quilltap.chat-sidebar.width', '400')
    const { container } = render(<ChatSidebar {...baseProps} narrowViewport={{ open: true, onOpenChange: jest.fn() }} />)

    const panel = container.querySelector<HTMLElement>('.qt-chat-sidebar')
    expect(panel).not.toBeNull()
    expect(panel!.classList.contains('qt-chat-sidebar-overlay')).toBe(true)
    expect(panel!.style.width).toBe('')
  })

  it('closes through the Salon\'s state on Escape and on a press outside, not on its toggle button', () => {
    const onOpenChange = jest.fn()
    render(
      <>
        <button type="button" {...{ [OVERLAY_TOGGLE_ATTRIBUTE]: '' }}>Participants</button>
        <p>Elsewhere on the page</p>
        <ChatSidebar {...baseProps} narrowViewport={{ open: true, onOpenChange }} />
      </>,
    )

    fireEvent.pointerDown(document.querySelector(`[${OVERLAY_TOGGLE_ATTRIBUTE}]`)!)
    expect(onOpenChange).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenLastCalledWith(false)

    onOpenChange.mockClear()
    fireEvent.pointerDown(document.querySelector('p')!)
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it('keeps the strip on a wide viewport (no narrowViewport given)', () => {
    localStorage.setItem('quilltap.chat-sidebar.collapsed', 'true')
    const { container } = render(<ChatSidebar {...baseProps} />)

    expect(container.querySelector('.qt-chat-sidebar-collapsed')).not.toBeNull()
  })
})
