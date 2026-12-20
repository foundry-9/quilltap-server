/**
 * MessageRow's Call Board presentation (#780): the body of an open entry. No
 * avatar, no Staff bar header and no `message-<id>` (the entry header carries
 * it); an Ariel terminal opens through a dialog launcher, never inline.
 */

import React from 'react'

import { MessageRow } from '@/app/salon/[id]/components/MessageRow'
import { renderWithQuery } from '../../../../helpers/renderWithQuery'

jest.mock('@/components/chat/LazyMessageContent', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div data-testid="content">{content}</div>,
}))
jest.mock('@/components/chat/MessageContent', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div>{content}</div>,
}))
// react-markdown and remark-gfm are ESM-only; the Atlas card renders through them.
jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => {} }))
jest.mock('@/components/terminal/TerminalEmbed', () => ({ TerminalEmbed: () => <div data-testid="inline-terminal" /> }))
jest.mock('@/app/salon/[id]/components/TerminalDialogLauncher', () => ({
  TerminalDialogLauncher: ({ sessionId }: { sessionId: string }) => <div data-testid="terminal-launcher">{sessionId}</div>,
}))
jest.mock('@/hooks/useChatMentions', () => ({ useChatMentions: () => [] }))

const noop = () => {}

function baseProps(message: Record<string, unknown>, extra: Record<string, unknown> = {}): React.ComponentProps<typeof MessageRow> {
  return {
    message: {
      id: 'msg-1',
      role: 'ASSISTANT',
      content: 'A line of prose.',
      createdAt: '2026-09-25T00:00:00.000Z',
      attachments: [],
      participantId: 'seat-1',
      ...message,
    },
    messageIndex: 0,
    isEditing: false,
    editContent: '',
    viewSourceMessageIds: new Set<string>(),
    swipeState: null,
    showResendButton: false,
    shouldShowAvatars: false,
    messageAvatar: null,
    isMultiChar: false,
    participantData: [],
    turnState: { currentTurnParticipantId: null } as never,
    streaming: false,
    waitingForResponse: false,
    userParticipantId: null,
    conciergeDisplay: { mode: 'BLUR' as const, showWarningBadges: true },
    onEditStart: noop,
    onEditSave: noop,
    onEditCancel: noop,
    onEditChange: noop,
    onToggleSourceView: noop,
    onDelete: noop,
    onGenerateSwipe: noop,
    onSwitchSwipe: noop,
    onCopyContent: noop,
    onResend: noop,
    onImageClick: noop,
    onHandleNudge: noop,
    onHandleQueue: noop,
    onHandleDequeue: noop,
    onHandleTalkativenessChange: noop,
    onHandleRemoveCharacter: noop,
    onHandleContinue: noop,
    ...extra,
  } as never
}

const ariel = {
  systemSender: 'ariel',
  systemKind: 'session-opened',
  content: 'Ariel opened a terminal.\n<!-- terminalSessionId:0a1b2c3d-0000-4000-8000-000000000001 -->',
}

describe('MessageRow on the Call Board', () => {
  it('drops the id, the avatar and the Staff bar header', () => {
    const { container } = renderWithQuery(
      <MessageRow
        {...baseProps(
          { systemSender: 'lantern', systemKind: 'story-background' },
          {
            presentation: 'board',
            shouldShowAvatars: true,
            messageAvatar: { name: 'The Lantern', avatarUrl: null },
            onToggleSystemMessageExpanded: noop,
          },
        )}
      />,
    )
    expect(container.querySelector('#message-msg-1')).toBeNull()
    expect(container.querySelector('[data-message-id]')).toBeNull()
    expect(container.querySelector('.qt-chat-system-bar')).toBeNull()
    expect(container.querySelector('.qt-chat-desktop-avatar')).toBeNull()
  })

  it('opens an Ariel terminal through the dialog launcher, not inline', () => {
    const { getByTestId, queryByTestId } = renderWithQuery(
      <MessageRow {...baseProps(ariel, { presentation: 'board', chatId: 'chat-1', onToggleSystemMessageExpanded: noop })} />,
    )
    expect(getByTestId('terminal-launcher').textContent).toBe('0a1b2c3d-0000-4000-8000-000000000001')
    expect(queryByTestId('inline-terminal')).toBeNull()
  })

  it('keeps the inline terminal and the Staff bar in the chat column', () => {
    const { container, getByTestId, queryByTestId } = renderWithQuery(
      <MessageRow {...baseProps(ariel, { chatId: 'chat-1', onToggleSystemMessageExpanded: noop })} />,
    )
    expect(getByTestId('inline-terminal')).toBeTruthy()
    expect(queryByTestId('terminal-launcher')).toBeNull()
    expect(container.querySelector('.qt-chat-system-bar')).not.toBeNull()
    expect(container.querySelector('#message-msg-1')).not.toBeNull()
  })
})
