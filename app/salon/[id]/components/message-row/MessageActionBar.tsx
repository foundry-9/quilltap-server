'use client'

import { Icon } from '@/components/ui/icon'
import { Tooltip } from '@/components/ui/Tooltip'
import { useSceneCloseContext } from '@/components/chat/scene-close/scene-close-context'
import { formatMessageTime } from '@/lib/format-time'
import { TokenBadge } from '@/components/chat/TokenBadge'
import { ConfirmationBadge } from './ConfirmationBadge'
import { getImageAttachments } from './helpers'
import type { Message, TokenDisplaySettings } from '@/components/chat/types'
import type { ParticipantData } from '@/lib/chat/turn-manager/types'

interface MessageActionBarProps {
  message: Message
  viewSourceMessageIds: Set<string>
  swipeState: { current: number; total: number } | null
  showResendButton: boolean
  hasLLMLogs?: boolean
  participantData: ParticipantData[]
  tokenDisplaySettings?: TokenDisplaySettings
  onToggleSystemMessageExpanded?: (messageId: string) => void
  onCopyContent: (content: string) => void
  onSaveImage?: (messageId: string, attachmentId: string) => void
  onToggleSourceView: (messageId: string) => void
  onEditStart: (message: Message) => void
  onDelete: (messageId: string) => void
  onGenerateSwipe: (messageId: string) => void
  /**
   * The Concierge's "Try uncensored": re-roll this line on the uncensored
   * desk. Offered on character lines only, and absent on a Locked chat.
   */
  onTryUncensored?: (messageId: string) => void
  /**
   * Inert while the line is being re-rolled: nothing here is safe to press at a
   * message whose content is mid-replacement (deleting it, or asking for a
   * second re-roll, most of all).
   */
  disabled?: boolean
  onReattribute?: (messageId: string) => void
  onViewLLMLogs?: (messageId: string) => void
  onResend: (message: Message) => void
  onSwitchSwipe: (swipeGroupId: string, direction: 'prev' | 'next') => void
}

/**
 * The in-message action bar pinned to the bottom of a message bubble: the icon
 * toolbar (copy, save-image, source toggle, edit, delete, regenerate,
 * re-attribute, LLM logs, resend, swipe) plus the timestamp and token badge.
 *
 * Every control names itself through {@link Tooltip} rather than the native
 * `title` attribute — the OS tooltip is unreliable under the Electron shell and
 * gave each button a slightly different hovering personality.
 */
export function MessageActionBar({
  message,
  viewSourceMessageIds,
  swipeState,
  showResendButton,
  hasLLMLogs,
  participantData,
  tokenDisplaySettings,
  onToggleSystemMessageExpanded,
  onCopyContent,
  onSaveImage,
  onToggleSourceView,
  onEditStart,
  onDelete,
  onGenerateSwipe,
  onTryUncensored,
  disabled = false,
  onReattribute,
  onViewLLMLogs,
  onResend,
  onSwitchSwipe,
}: MessageActionBarProps) {
  // Scene closing: offered on a message that lies after the latest close.
  const sceneClose = useSceneCloseContext()
  const closable = !!sceneClose && !disabled && message.role !== 'TOOL' && sceneClose.isClosable(message)
  return (
    <div className={`qt-chat-message-action-bar${disabled ? ' qt-chat-message-action-bar-disabled' : ''}`}>
      <div className="qt-chat-message-action-bar-icons">
        {/* Collapse (Staff-authored messages only) */}
        {message.systemSender && onToggleSystemMessageExpanded && (
          <Tooltip content="Collapse this message">
            <button
              type="button"
              onClick={() => onToggleSystemMessageExpanded(message.id)}
              className="qt-chat-message-action-icon"
              aria-label="Collapse this message"
            >
              <Icon name="chevron-down" className="rotate-180" />
            </button>
          </Tooltip>
        )}
        {/* Copy */}
        <Tooltip content="Copy message">
          <button
            type="button"
            onClick={() => onCopyContent(message.content)}
            className="qt-chat-message-action-icon"
            aria-label="Copy message"
          >
            <Icon name="copy" />
          </button>
        </Tooltip>
        {/* Save image (only when one or more image attachments are present) */}
        {onSaveImage && getImageAttachments(message).length > 0 && (
          <Tooltip
            content={getImageAttachments(message).length > 1
              ? 'Save an image to a photo album'
              : 'Save image to a photo album'}
          >
            <button
              type="button"
              onClick={() => {
                const images = getImageAttachments(message)
                if (images.length > 0) {
                  onSaveImage(message.id, images[0].id)
                }
              }}
              className="qt-chat-message-action-icon"
              aria-label="Save image to a photo album"
            >
              <Icon name="bookmark" />
            </button>
          </Tooltip>
        )}
        {/* View source/rendered */}
        <Tooltip content={viewSourceMessageIds.has(message.id) ? 'View rendered' : 'View source'}>
          <button
            type="button"
            onClick={() => onToggleSourceView(message.id)}
            className="qt-chat-message-action-icon"
            aria-label={viewSourceMessageIds.has(message.id) ? 'View rendered' : 'View source'}
          >
            {viewSourceMessageIds.has(message.id) ? (
              <Icon name="eye" />
            ) : (
              <Icon name="code" />
            )}
          </button>
        </Tooltip>
        {/* Edit — any line: the operator's, a character's, a Staff row's */}
        <Tooltip content="Edit message">
          <button
            type="button"
            onClick={() => onEditStart(message)}
            className="qt-chat-message-action-icon"
            aria-label="Edit message"
          >
            <Icon name="pencil" />
          </button>
        </Tooltip>
        {/* Delete */}
        <Tooltip content="Delete message">
          <button
            type="button"
            onClick={() => onDelete(message.id)}
            className="qt-chat-message-action-icon qt-chat-message-action-icon-danger"
            aria-label="Delete message"
          >
            <Icon name="trash" />
          </button>
        </Tooltip>
        {/* Regenerate (assistant messages only) */}
        {message.role === 'ASSISTANT' && (
          <Tooltip content="Regenerate response">
            <button
              type="button"
              onClick={() => onGenerateSwipe(message.id)}
              className="qt-chat-message-action-icon"
              aria-label="Regenerate response"
            >
              <Icon name="refresh" />
            </button>
          </Tooltip>
        )}
        {/* Try uncensored (character lines only; absent on a Locked chat) */}
        {message.role === 'ASSISTANT' && !message.systemSender && onTryUncensored && (
          <Tooltip content="Try uncensored — regenerate on the Concierge's uncensored desk">
            <button
              type="button"
              onClick={() => onTryUncensored(message.id)}
              className="qt-chat-message-action-icon"
              aria-label="Try uncensored"
            >
              <Icon name="shield" />
            </button>
          </Tooltip>
        )}
        {/* Re-attribute (when other participants exist) */}
        {onReattribute && participantData.filter(p => p.id !== message.participantId).length > 0 && (
          <Tooltip content="Re-attribute to a different participant">
            <button
              type="button"
              onClick={() => onReattribute(message.id)}
              className="qt-chat-message-action-icon"
              aria-label="Re-attribute to a different participant"
            >
              <Icon name="swap" />
            </button>
          </Tooltip>
        )}
        {closable && (
          <Tooltip content="Close the scene through here">
            <button
              type="button"
              onClick={() => sceneClose!.onCloseThrough(message.id)}
              className="qt-chat-message-action-icon"
              aria-label="Close the scene through here"
            >
              <Icon name="book" />
            </button>
          </Tooltip>
        )}
        {closable && (
          <Tooltip content="Dismiss everything before here">
            <button
              type="button"
              onClick={() => sceneClose!.onDismissBefore(message.id)}
              className="qt-chat-message-action-icon"
              aria-label="Dismiss everything before here"
            >
              <Icon name="eye-off" />
            </button>
          </Tooltip>
        )}
        {/* View LLM Logs (assistant messages with logs) */}
        {hasLLMLogs && message.role === 'ASSISTANT' && onViewLLMLogs && (
          <Tooltip content="View LLM request/response logs">
            <button
              type="button"
              onClick={() => onViewLLMLogs(message.id)}
              className="qt-chat-message-action-icon"
              aria-label="View LLM request/response logs"
            >
              <Icon name="cpu" />
            </button>
          </Tooltip>
        )}
        {/* Answer-confirmation verdict (only present when a check ran) */}
        <ConfirmationBadge message={message} />
        {/* Resend (user messages only) */}
        {message.role === 'USER' && showResendButton && (
          <Tooltip content="Resend this message">
            <button
              type="button"
              onClick={() => onResend(message)}
              className="qt-chat-message-action-icon"
              aria-label="Resend this message"
            >
              <Icon name="send" />
            </button>
          </Tooltip>
        )}
        {/* Swipe controls */}
        {message.role === 'ASSISTANT' && swipeState && swipeState.total > 1 && (
          <>
            <Tooltip content="Previous response">
              <button
                type="button"
                onClick={() => onSwitchSwipe(message.swipeGroupId!, 'prev')}
                disabled={swipeState.current === 0}
                className="qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed"
                aria-label="Previous response"
              >
                <Icon name="chevron-left" />
              </button>
            </Tooltip>
            <span className="qt-text-xs px-1">
              {swipeState.current + 1}/{swipeState.total}
            </span>
            <Tooltip content="Next response">
              <button
                type="button"
                onClick={() => onSwitchSwipe(message.swipeGroupId!, 'next')}
                disabled={swipeState.current === swipeState.total - 1}
                className="qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed"
                aria-label="Next response"
              >
                <Icon name="chevron-right" />
              </button>
            </Tooltip>
          </>
        )}
      </div>
      <div className="qt-chat-message-action-timestamp flex items-center gap-2">
        <span>{formatMessageTime(message.createdAt)}</span>
        {tokenDisplaySettings?.showPerMessageTokens && (message.promptTokens || message.completionTokens) && (
          <TokenBadge
            promptTokens={message.promptTokens}
            completionTokens={message.completionTokens}
            totalTokens={message.tokenCount}
            showTokens={tokenDisplaySettings.showPerMessageTokens}
            showCost={tokenDisplaySettings.showPerMessageCost}
          />
        )}
      </div>
    </div>
  )
}
