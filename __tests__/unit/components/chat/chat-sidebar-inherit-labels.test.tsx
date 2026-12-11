/**
 * The chat sidebar's Inherit options say what they inherit and from where
 * (refactor 4.17 spec 6, §5.7): "Inherit (on, from project Harbour Lights)",
 * "Inherit (off, from Settings)", "Inherit (off, default)". They read the chat
 * GET's `inheritedSettings`; without it they read plain "Inherit". The agent
 * mode badge, which has no Inherit option, carries a note while the chat has
 * no choice of its own.
 */
import React from 'react'
import { render, screen, within } from '@testing-library/react'
import { ChatSidebar } from '@/components/chat/ChatSidebar'
import { resolveInheritedChatSettings, type InheritedChatSettings } from '@/lib/settings/chat-ladder'

jest.mock('@/hooks/useChatMentions', () => ({ useChatMentionList: () => [] }))
jest.mock('@/components/ui/icon', () => ({ Icon: () => null }))
jest.mock('@/components/chat/ChatScenarioControl', () => ({ ChatScenarioControl: () => null }))
jest.mock('@/components/chat/ChatConceptsNamed', () => ({ ChatConceptsNamed: () => null }))
jest.mock('@/hooks/useChatSettingsQuery', () => ({ useChatSettingsQuery: () => ({ data: true }) }))
jest.mock('@/lib/hooks/use-profiles', () => ({
  useApiKeysQuery: () => ({ data: [] }),
  useImageProfilesQuery: () => ({ data: [] }),
  useRoleplayTemplatesQuery: () => ({ data: [] }),
}))
jest.mock('@/lib/hooks/use-patch-chat', () => ({
  usePatchChat: () => ({ patch: jest.fn(), update: jest.fn(), isSaving: () => false }),
}))
jest.mock('@/lib/hooks/use-web-search-settings', () => ({
  useWebSearchSettings: () => ({
    data: { providers: [{ providerName: 'lamplight', displayName: 'Lamplight Search', requiresApiKey: false, ready: true }] },
    isLoading: false,
  }),
}))
// Mount only the Chat and Visibility cards; the other sections are not under test.
jest.mock('@/components/ui/CollapsibleCard', () => ({
  CollapsibleCard: ({ title, children }: { title: string; children: React.ReactNode }) =>
    title === 'Chat' || title === 'Visibility' ? <section aria-label={title}>{children}</section> : null,
}))

const baseProps = {
  chatId: 'chat-1',
  participants: [],
  turnState: { spokenSinceUserTurn: [], currentTurnParticipantId: null, queue: [], lastSpeakerId: null } as never,
  turnSelectionResult: null,
  isGenerating: false,
  userParticipantId: null,
  onAgentModeToggle: jest.fn(),
  onSetCoreWhisperEnabled: jest.fn(),
  onSetCoreWhisperInterval: jest.fn(),
  onSetShowThinking: jest.fn(),
  onSetAnswerConfirmationOverride: jest.fn(),
  onSetWebSearchProviderName: jest.fn(),
}

/** A project chat whose rungs are set at different levels. */
function inherited(): InheritedChatSettings {
  return resolveInheritedChatSettings({
    project: {
      defaultAgentModeEnabled: true,
      answerConfirmationOverride: 'ON',
      defaultAlertCharactersOfLanternImages: true,
      webSearchProviderName: 'lamplight',
    },
    character: { coreWhisperEnabled: false },
    instance: { thinkingDisplay: { defaultVisible: false }, coreWhisper: { interval: 9 } },
  }, { project: 'Harbour Lights', character: 'Ada Quill' })
}

describe('ChatSidebar Inherit labels', () => {
  beforeEach(() => {
    localStorage.setItem('quilltap.chat-sidebar.collapsed', 'false')
  })

  it('names the value and the source on each Inherit option', () => {
    render(<ChatSidebar {...baseProps} inheritedSettings={inherited()} agentModeEnabled agentModeChatValue={null} />)
    const visibility = screen.getByRole('region', { name: 'Visibility' })
    const chat = screen.getByRole('region', { name: 'Chat' })

    expect(within(visibility).getByRole('option', { name: 'Inherit (never, from character Ada Quill)' })).toBeInTheDocument()
    expect(within(visibility).getByRole('option', { name: 'Inherit (9 turns, from Settings)' })).toBeInTheDocument()
    expect(within(visibility).getByRole('option', { name: 'Inherit (hide, from Settings)' })).toBeInTheDocument()
    expect(within(visibility).getByRole('option', { name: 'Inherit (on, from project Harbour Lights)' })).toBeInTheDocument()
    expect(within(visibility).getByRole('option', { name: 'Inherit (Lamplight Search, from project Harbour Lights)' })).toBeInTheDocument()
    expect(within(chat).getByRole('option', { name: 'Inherit (on, from project Harbour Lights)' })).toBeInTheDocument()
    expect(within(chat).getByText('Inherited (on, from project Harbour Lights)')).toBeInTheDocument()
  })

  it('says "default" when nothing above the chat sets a value', () => {
    render(<ChatSidebar {...baseProps} inheritedSettings={resolveInheritedChatSettings({})} agentModeEnabled={false} agentModeChatValue={null} />)
    const visibility = screen.getByRole('region', { name: 'Visibility' })
    const chat = screen.getByRole('region', { name: 'Chat' })

    expect(within(visibility).getByRole('option', { name: 'Inherit (off, default)' })).toBeInTheDocument()
    expect(within(visibility).getByRole('option', { name: 'Inherit (automatic, default)' })).toBeInTheDocument()
    expect(within(chat).getByRole('option', { name: 'Inherit (off, default)' })).toBeInTheDocument()
    expect(within(chat).getByText('Inherited (off, default)')).toBeInTheDocument()
  })

  it('drops the agent-mode note once the chat has a choice of its own', () => {
    render(<ChatSidebar {...baseProps} inheritedSettings={inherited()} agentModeEnabled={false} agentModeChatValue={false} />)
    const chat = screen.getByRole('region', { name: 'Chat' })
    expect(within(chat).queryByText(/^Inherited \(/)).not.toBeInTheDocument()
  })

  it('reads plain "Inherit" without inheritedSettings', () => {
    render(<ChatSidebar {...baseProps} />)
    const visibility = screen.getByRole('region', { name: 'Visibility' })
    expect(within(visibility).getAllByRole('option', { name: 'Inherit' }).length).toBeGreaterThanOrEqual(5)
  })
})
