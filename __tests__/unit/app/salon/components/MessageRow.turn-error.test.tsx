/**
 * The inline turn error (S13.P4): a failed send leaves one line under the
 * operator's message, beside Resend, saying why no reply came. The row draws
 * it only while it offers Resend, and the memoised row re-renders when the
 * error comes or goes.
 */

import React from 'react'
import { within } from '@testing-library/react'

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
jest.mock('@/components/terminal/TerminalEmbed', () => ({ TerminalEmbed: () => null }))
jest.mock('@/hooks/useChatMentions', () => ({ useChatMentions: () => [] }))

const noop = () => {}

function baseProps(message: Record<string, unknown>, extra: Record<string, unknown> = {}) {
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
  } as unknown as React.ComponentProps<typeof MessageRow>
}

const REASON = 'Failed to generate response: the provider refused the key'

function userRow(extra: Record<string, unknown>) {
  return <MessageRow {...baseProps({ role: 'USER', content: 'To the airship, then.' }, extra)} />
}

describe('MessageRow inline turn error', () => {
  it('draws the reason under the message, beside Resend', () => {
    const { container } = renderWithQuery(userRow({ showResendButton: true, turnError: REASON }))
    const row = within(container.querySelector('.qt-chat-message-row') as HTMLElement)

    const line = row.getByTestId('message-turn-error')
    expect(line).toHaveClass('qt-message-turn-error')
    expect(line).toHaveTextContent(REASON)
    // No live-region role: the toast already announced it.
    expect(line).not.toHaveAttribute('role')
    expect(row.getByRole('button', { name: 'Resend this message' })).toBeInTheDocument()
  })

  it('draws nothing where Resend is not offered', () => {
    const { container } = renderWithQuery(userRow({ showResendButton: false, turnError: REASON }))
    expect(within(container).queryByTestId('message-turn-error')).toBeNull()
  })

  it('draws nothing without an error', () => {
    const { container } = renderWithQuery(userRow({ showResendButton: true, turnError: null }))
    expect(within(container).queryByTestId('message-turn-error')).toBeNull()
  })

  it('re-renders the memoised row when the error comes and when it clears', () => {
    const { container, rerender } = renderWithQuery(userRow({ showResendButton: true, turnError: null }))
    expect(within(container).queryByTestId('message-turn-error')).toBeNull()

    rerender(userRow({ showResendButton: true, turnError: REASON }))
    expect(within(container).getByTestId('message-turn-error')).toHaveTextContent(REASON)

    rerender(userRow({ showResendButton: true, turnError: null }))
    expect(within(container).queryByTestId('message-turn-error')).toBeNull()
  })
})
