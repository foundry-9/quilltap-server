'use client'

/**
 * ChatCard - Unified chat list item component
 *
 * Used across multiple pages to display chat items in a consistent way:
 * - /chats - Main chats list
 * - /projects/[id] - Project detail page chats section
 * - /aurora/[id]?section=history - the character page's History section
 *
 * Configure via props to show/hide features based on context.
 */

import { activateOnKey } from '@/components/ui/activate-on-key'
import { useState } from 'react'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import Link from 'next/link'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'
import { TagDisplay } from '@/components/tags/tag-display'
import { useUserCharacterDisplayName } from '@/hooks/usePersonaDisplayName'
import AvatarStack from '@/components/ui/AvatarStack'
import { formatChatListDate } from '@/lib/format-time'
import { DAY_GRANULARITY_MS, useNow } from '@/hooks/useNow'
import { useNarrowLayout } from '@/hooks/useNarrowLayout'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { Icon } from '@/components/ui/icon'
import { chatActivityAt } from '@/lib/chat/chat-activity'
import { ConciergeMark } from '@/components/chat/ConciergeMark'
import { Tooltip } from '@/components/ui/Tooltip'
import type { ConciergeProvenance, ConciergeState } from '@/lib/concierge/chat-override'
import type { ConciergeModeReason } from '@/lib/schemas/chat.types'
import type { ScriptoriumStatus } from '@/lib/scriptorium/status'

// ============================================================================
// Types
// ============================================================================

export interface ChatCardParticipant {
  id: string
  name: string
  avatarUrl?: string | null
  defaultImageId?: string | null
  defaultImage?: {
    id: string
    filepath: string
    url?: string | null
  } | null
  tags?: string[]
}

export interface ChatCardTag {
  tag: {
    id: string
    name: string
  }
}

export interface ChatCardProject {
  id: string
  name: string
  color?: string | null
}

export interface ChatCardUserCharacter {
  id: string
  name: string
  title?: string | null
}

export interface ChatCardData {
  id: string
  title: string | null
  messageCount: number
  /** Number of memories associated with this chat */
  memoryCount?: number
  participants: ChatCardParticipant[]
  tags?: ChatCardTag[]
  createdAt: string
  updatedAt: string
  lastMessageAt?: string
  project?: ChatCardProject | null
  userCharacter?: ChatCardUserCharacter | null
  /** Last message preview text (optional) */
  previewText?: string | null
  /** Story background image URL - displayed instead of avatars when present */
  storyBackgroundUrl?: string | null
  /** The derived Concierge state — never a stored column */
  conciergeState?: ConciergeState
  /** Who put the chat in its state; `null` for Moderated */
  conciergeSetBy?: ConciergeProvenance
  /** Why the chat is in its state; `null` for Moderated */
  conciergeReason?: ConciergeModeReason | null
  /** The classifier's categories, shown on the mark's tooltip */
  dangerCategories?: string[]
  /** Scriptorium status: none = no chunks yet, rendered = chunks awaiting embeddings, embedded = fully indexed */
  scriptoriumStatus?: ScriptoriumStatus
  /** Whether this chat is an autonomous character-to-character room (4.6) */
  isAutonomous?: boolean
}

/** The Scriptorium badge's tooltip for each status. */
const SCRIPTORIUM_TOOLTIPS: Record<ScriptoriumStatus, string> = {
  embedded: 'Search index: transcribed and indexed, every word findable — click to re-render',
  rendered: 'Search index: transcribed, the indexing still under way — click to re-render',
  none: 'Search index: not yet transcribed — click to render and index',
}

export interface ChatCardProps {
  chat: ChatCardData
  /** Show avatar stack - default true */
  showAvatars?: boolean
  /** Show project indicator - default true */
  showProject?: boolean
  /** Show message preview text - default false */
  showPreview?: boolean
  /** Use relative date formatting (Today, Yesterday, etc.) - default false */
  useRelativeDates?: boolean
  /** Action type: 'delete' permanently deletes, 'remove' just unlinks from project */
  actionType?: 'delete' | 'remove'
  /** Callback for delete action */
  onDelete?: (chatId: string) => void
  /** Callback for remove action (unlink from project) */
  onRemove?: (chatId: string) => void
  /** Callback for memory re-extraction action */
  onReextractMemories?: (chatId: string) => void
  /** Callback for Scriptorium re-render action */
  onRenderConversation?: (chatId: string) => void
  /** Whether this card should be highlighted (e.g., newly imported) */
  highlighted?: boolean
  /** Ref to forward to the card element */
  cardRef?: React.Ref<HTMLDivElement>
  /** Context for character view - provides fallback title */
  characterName?: string
}


// ============================================================================
// Helpers
// ============================================================================

/**
 * Format participant names for display
 */
function formatParticipantNames(participants: ChatCardParticipant[]): string {
  if (participants.length === 0) return 'Unknown'
  if (participants.length === 1) return participants[0].name
  if (participants.length === 2) return `${participants[0].name} + ${participants[1].name}`
  return participants.map(p => p.name).join(' + ')
}

// ============================================================================
// Component
// ============================================================================

export function ChatCard({
  chat,
  showAvatars = true,
  showProject = true,
  showPreview = false,
  useRelativeDates = false,
  actionType = 'delete',
  onDelete,
  onRemove,
  onReextractMemories,
  onRenderConversation,
  highlighted = false,
  cardRef,
  characterName,
}: ChatCardProps) {
  const navigate = useWorkspaceNavigate()
  const { formatCharacterName } = useUserCharacterDisplayName()
  const { copied: copiedLink, copy: copyLink } = useCopyToClipboard(1500)

  // A day-boundary tick — one timer, firing once at local midnight — is all
  // this readout needs to roll "today" over to "Yesterday" on a list that
  // has been open since last night.
  const nowMs = useNow(DAY_GRANULARITY_MS)
  // On a phone four large portraits (about 320 pixels) are wider than the
  // card; two small ones take the thumbnail's width, so the words keep room.
  const narrow = useNarrowLayout()

  const participantNames = formatParticipantNames(chat.participants)
  const dateStr = formatChatListDate(
    chatActivityAt(chat),
    useRelativeDates,
    nowMs,
  )
  const displayTitle = chat.title || (characterName ? `Chat with ${characterName}` : 'Untitled Chat')

  const handleCopyLink = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const url = `${window.location.origin}/salon/${chat.id}`
    if (await copyLink(url)) {
      showSuccessToast('Link copied to clipboard')
    } else {
      showErrorToast('Failed to copy link')
    }
  }

  const handleCardClick = (e: React.MouseEvent) => {
    // Don't navigate if clicking on a button or link
    if ((e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('a[href]')) {
      return
    }
    navigate(`/salon/${chat.id}`)
  }

  const handleAction = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (actionType === 'delete' && onDelete) {
      onDelete(chat.id)
    } else if (actionType === 'remove' && onRemove) {
      onRemove(chat.id)
    }
  }

  return (
    <div
      ref={cardRef}
      className="qt-entity-card chat-card relative cursor-pointer hover:qt-bg-surface-alt transition-colors"
      onClick={handleCardClick}
      role="button"
      tabIndex={0}
      onKeyDown={activateOnKey}
    >
      {/* Highlight animation arrow for imported chats */}
      {highlighted && (
        <div className="absolute right-4 top-1/2 transform -translate-y-1/2 pointer-events-none chat-card-highlight-arrow">
          <span className="text-6xl qt-text-warning font-black" style={{ textShadow: '0 0 10px rgba(255, 255, 0, 0.8)' }}>←</span>
        </div>
      )}

      <div className="flex items-stretch justify-between gap-4">
        <div className="flex items-stretch flex-1 min-w-0 gap-4">
          {/* Story background thumbnail (preferred) or Avatar stack */}
          {showAvatars && chat.storyBackgroundUrl ? (
            <div className="flex-shrink-0 self-stretch w-24 min-h-[4rem] max-h-32 rounded-lg overflow-hidden qt-bg-muted">
              <img
                src={chat.storyBackgroundUrl}
                alt=""
                className="w-full h-full object-cover"
              />
            </div>
          ) : showAvatars && chat.participants.length > 0 ? (
            <AvatarStack
              entities={chat.participants}
              size={narrow ? 'sm' : 'lg'}
              maxDisplay={narrow ? 2 : undefined}
            />
          ) : null}

          {/* Content */}
          <div className="flex-1 min-w-0">
            {/* Title row */}
            <div className="flex items-center gap-2 mb-1 flex-wrap">
              <h3 className="qt-card-title truncate min-w-0">
                {displayTitle}
              </h3>
              <Tooltip content="Messages">
                <span className="chat-card__badge inline-flex items-center gap-1 rounded-full qt-bg-primary/10 px-2.5 py-0.5 qt-body-sm font-semibold flex-shrink-0">
                  <Icon name="chat" className="w-3 h-3" />
                  {chat.messageCount}
                </span>
              </Tooltip>
              {chat.memoryCount !== undefined && (
                <Tooltip content="Memories — click to delete and re-extract">
                  <button
                    type="button"
                    className="chat-card__badge inline-flex items-center gap-1 rounded-full qt-bg-primary/10 px-2.5 py-0.5 qt-body-sm font-semibold flex-shrink-0 hover:qt-bg-primary/20 transition-colors cursor-pointer"
                    aria-label={`${chat.memoryCount} memories — delete and re-extract`}
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      onReextractMemories?.(chat.id)
                    }}
                  >
                    <Icon name="book" className="w-3 h-3" />
                    {chat.memoryCount}
                  </button>
                </Tooltip>
              )}
              {chat.scriptoriumStatus !== undefined && (
                <Tooltip content={SCRIPTORIUM_TOOLTIPS[chat.scriptoriumStatus]}>
                  <button
                    type="button"
                    className={`chat-card__badge inline-flex items-center gap-1 rounded-full px-2 py-0.5 qt-body-sm font-semibold flex-shrink-0 transition-colors cursor-pointer ${
                      chat.scriptoriumStatus === 'embedded'
                        ? 'qt-bg-success/10 qt-text-success hover:qt-bg-success/20'
                        : chat.scriptoriumStatus === 'rendered'
                        ? 'qt-bg-warning/10 qt-text-warning hover:qt-bg-warning/20'
                        : 'qt-bg-destructive/10 qt-text-destructive hover:qt-bg-destructive/20'
                    }`}
                    aria-label={SCRIPTORIUM_TOOLTIPS[chat.scriptoriumStatus]}
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      onRenderConversation?.(chat.id)
                    }}
                  >
                    <Icon name="file" className="w-3 h-3" />
                  </button>
                </Tooltip>
              )}
              {chat.conciergeState && (
                <ConciergeMark
                  conciergeState={chat.conciergeState}
                  conciergeSetBy={chat.conciergeSetBy}
                  conciergeReason={chat.conciergeReason}
                  dangerCategories={chat.dangerCategories}
                  className="text-sm flex-shrink-0"
                />
              )}
              {chat.isAutonomous && (
                <Tooltip content="Autonomous character-to-character room">
                  <span className="chat-card__badge inline-flex items-center gap-1 rounded-full qt-bg-muted qt-text-secondary px-2 py-0.5 qt-body-sm font-semibold flex-shrink-0">
                    <Icon name="clock" className="w-3 h-3" />
                    Autonomous
                  </span>
                </Tooltip>
              )}
              <Tooltip content="Copy link to this chat">
                <button
                  type="button"
                  className="chat-card__badge inline-flex items-center justify-center rounded-full qt-bg-muted qt-text-secondary w-6 h-6 flex-shrink-0 hover:qt-bg-surface-alt transition-colors cursor-pointer"
                  aria-label="Copy link to this chat"
                  onClick={handleCopyLink}
                >
                  {copiedLink ? (
                    <Icon name="check" className="w-3 h-3 qt-text-success" />
                  ) : (
                    <Icon name="link" className="w-3 h-3" />
                  )}
                </button>
              </Tooltip>
            </div>

            {/* Metadata row */}
            <p className="qt-text-small qt-text-secondary">
              {showAvatars && participantNames}
              {chat.userCharacter && (
                <>
                  {showAvatars && ' with '}
                  {!showAvatars && 'with '}
                  {formatCharacterName(chat.userCharacter)}
                </>
              )}
              {(showAvatars || chat.userCharacter) && ' \u2022 '}
              {dateStr}
            </p>

            {/* Preview text */}
            {showPreview && chat.previewText && (
              <p className="qt-text-small qt-text-secondary line-clamp-1 mt-2">
                {chat.previewText}
              </p>
            )}

            {/* Project & Tags row */}
            {((showProject && chat.project) || (chat.tags && chat.tags.length > 0)) && (
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                {showProject && chat.project && (
                  <Link
                    href={`/prospero/${chat.project.id}`}
                    className="inline-flex items-center gap-1 qt-text-xs px-2 py-1 rounded-full qt-bg-muted hover:qt-bg-surface-alt transition-colors"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Icon name="folder" className="w-3 h-3" style={chat.project.color ? { color: chat.project.color } : undefined} />
                    <span>{chat.project.name}</span>
                  </Link>
                )}
                {chat.tags && chat.tags.length > 0 && (
                  <TagDisplay tags={chat.tags.map(ct => ct.tag)} />
                )}
              </div>
            )}
          </div>
        </div>

        {/* Action button */}
        {(onDelete || onRemove) && (
          <div className="flex items-center">
            <Tooltip content={actionType === 'delete' ? 'Delete chat' : 'Remove from project'}>
              <button
                onClick={handleAction}
                className={
                  actionType === 'delete'
                    ? 'chat-card__action qt-button-icon qt-button-ghost h-10 w-10 hover:qt-text-destructive'
                    : 'inline-flex h-10 w-10 items-center justify-center rounded-lg qt-bg-muted qt-text-secondary shadow transition hover:qt-text-destructive hover:qt-bg-destructive/10'
                }
                aria-label={actionType === 'delete' ? 'Delete chat' : 'Remove from project'}
              >
                {actionType === 'delete' ? (
                  <Icon name="trash" className="w-5 h-5" />
                ) : (
                  <Icon name="close" className="w-5 h-5" />
                )}
              </button>
            </Tooltip>
          </div>
        )}
      </div>
    </div>
  )
}

// ============================================================================
// CSS Animation (add to parent component or global styles)
// ============================================================================

/**
 * Add this CSS to the parent component for highlight animation:
 *
 * @keyframes chatCardHighlight {
 *   0% { opacity: 1; transform: translateX(0); }
 *   50% { opacity: 1; transform: translateX(10px); }
 *   100% { opacity: 0; transform: translateX(10px); }
 * }
 * .chat-card-highlight-arrow {
 *   animation: chatCardHighlight 2.5s ease-out forwards;
 * }
 */
