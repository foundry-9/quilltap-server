'use client'

import type { Virtualizer } from '@tanstack/react-virtual'
import type { EditImpactState } from '../hooks/useMessageActions'
import ToolMessage from '@/components/chat/ToolMessage'
import type { ParticipantData } from '@/lib/chat/turn-manager/types'
import type { TurnState } from '@/lib/chat/turn-manager'
import type { RenderingPattern, DialogueDetection } from '@/lib/schemas/template.types'
import type { Message, CharacterData, ChatSettings } from '@/components/chat/types'
import type { SwipeState } from '../hooks/useChatData'
import {
  isCollapsedAnnouncement,
  renderItemMessageIds,
  renderItemNotices,
  type NoticeEntry,
  type RenderItem,
} from '../announcement-render-items'
import { useCallback, useMemo, type ReactNode } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { closeDividersByMessage, useSceneCloseContext } from '@/components/chat/scene-close/scene-close-context'
import { SceneCloseDivider } from '@/components/chat/scene-close/SceneCloseDivider'
import type { SceneCloseView } from '@/lib/hooks/use-scene-closes'
import { Icon } from '@/components/ui/icon'
import { MessageRow } from './MessageRow'
import { AnnouncementGroup } from './AnnouncementChip'
import { CallBoardCell, CallBoardHeader, type CallBoardCellState } from './CallBoard'
import { getAnnouncementSenderName } from './system-message-labels'
import { GreenRoomPanel } from './GreenRoomPanel'
import { isOperatorAuthoredAnnouncement } from '../whisper-visibility'
import { resolveToolRowAttributionMessage } from '../group-tool-messages'
import { StreamingMessage } from './StreamingMessage'
import type { StreamingToolBatch, TurnError } from '../hooks/useSSEStreaming'
import type { RegenerationState } from '../hooks/useRegeneration'
import type { ConciergeRetryHandlers } from '../concierge-retry'
import { useDeferredMeasureRef } from '../hooks/useDeferredMeasureRef'
import type { MessageAvatarInfo } from './message-row/types'

interface VirtualizedMessageListProps {
  /** Flat (post-tool-grouping) message list. Still needed for the TOOL-row
   *  backward participant-walk and the near-end forceRender heuristic. */
  messages: Message[]
  /** Render-items the virtualizer indexes over: messages + packed announcement groups. */
  renderItems: RenderItem[]
  /** Flip a docked Green Room card's record open or shut. */
  onToggleGreenRoom: (roomId: string) => void
  virtualizer: Virtualizer<HTMLDivElement, Element>
  messagesContainerRef: React.RefObject<HTMLDivElement | null>
  messagesEndRef: React.RefObject<HTMLDivElement | null>
  // Message display
  editingMessageId: string | null
  editContent: string
  viewSourceMessageIds: Set<string>
  /** IDs of system-author messages that the user has explicitly expanded */
  expandedSystemMessageIds: Set<string>
  /** Toggle expansion state for a system-author message */
  onToggleSystemMessageExpanded: (messageId: string) => void
  swipeStates: Record<string, SwipeState>
  /** Swipe a group one variant left or right (reads live state, #264). */
  onSwitchSwipe: (groupId: string, direction: 'prev' | 'next') => void
  // Appearance
  /** `undefined` while the settings query is in flight; every read below defaults. */
  chatSettings: ChatSettings | null | undefined
  roleplayRenderingPatterns: RenderingPattern[] | undefined
  roleplayDialogueDetection: DialogueDetection | null | undefined
  // Multi-char
  isMultiChar: boolean
  participantData: ParticipantData[]
  turnState: TurnState
  streaming: boolean
  streamingContent: string
  waitingForResponse: boolean
  /** Chat ID for terminal embed rendering */
  chatId: string
  // Message actions - signatures match useMessageActions return type
  messageActions: {
    startEdit: (message: Message) => void
    saveEdit: (messageId: string) => Promise<void>
    cancelEdit: () => void
    editImpact: EditImpactState | null
    regenerateMemoriesOnSave: boolean
    setRegenerateMemoriesOnSave: (value: boolean) => void
    toggleSourceView: (messageId: string) => void
    deleteMessage: (messageId: string) => Promise<void>
    copyMessageContent: (content: string) => void | Promise<void>
    resendMessage: (message: Message) => Promise<void>
    canResendMessage: (messageId: string) => boolean
  }
  /**
   * The last failed send's reason. Drawn on the row that offers Resend (at
   * most one: the last user line nothing has answered), and nowhere else.
   */
  turnError?: TurnError | null
  /**
   * The in-flight regeneration, if any, and the door to starting one. The state
   * reaches exactly the row whose id it names; every other row is untouched.
   */
  regeneration: RegenerationState | null
  onRegenerate: (messageId: string) => void
  // Handlers
  setEditContent: (content: string) => void
  onOverrideDangerFlag: (messageId: string) => void
  /**
   * The Concierge's "Try uncensored" handlers for text lines, pictures and the
   * Lantern's refused backdrop. Absent on a Locked chat, which hides the buttons.
   */
  conciergeRetry?: ConciergeRetryHandlers
  onReattribute: (messageId: string) => void
  onImageClick: (filepath: string, filename: string, fileId?: string) => void
  /** Opens the SaveImageDialog for one image attachment on a message. */
  onSaveImage?: (messageId: string, attachmentId: string) => void
  fetchChat: () => Promise<void>
  // LLM logs
  messagesWithLogs: Set<string>
  onViewLLMLogs: (messageId: string) => void
  // In-progress tool calls, batched by prose offset, for the streaming bubble
  streamingToolBatches: StreamingToolBatch[]
  // Streaming message display
  getRespondingCharacter: () => CharacterData | undefined
  shouldShowAvatars: () => boolean
  getFirstCharacter: () => CharacterData | null | undefined
  getMessageAvatar: (message: Message) => MessageAvatarInfo | null
  /** Mapping of participant IDs to display names for whisper labels */
  participantNames?: Record<string, string>
  /** Character id → name, for naming a Staff bar's `customAnnouncer` */
  announcerNames?: Record<string, string>
  /** The operator's own userId, for resolving a self-targeted whisper label to "you" (Bug 30). */
  currentUserId?: string | null
  /** Set of participant IDs controlled by the user */
  userParticipantIdSet?: Set<string>
  /** Whether the Concierge has flagged this chat as dangerous */
  isDangerousChat?: boolean
  /**
   * How flagged content looks in this chat — `resolveConciergeSettings(...).display`,
   * resolved per chat by the caller (plain when off duty, no badges on an
   * Unmoderated chat).
   */
  conciergeDisplay?: NonNullable<ChatSettings['conciergeSettings']>['display']
  /** Resolved per-chat thinking visibility (chat.showThinking ?? global default). DISPLAY ONLY. */
  showThinking?: boolean
  /** Whether thinking blocks start collapsed (global default). */
  thinkingCollapsedByDefault?: boolean
  /** Live cumulative reasoning ("thinking") for the in-progress streaming message. DISPLAY ONLY. */
  streamingReasoning?: string
  /**
   * Storyteller "all at once": one live bubble per concurrent speaker, beside
   * the ordinary streaming slot.
   */
  concurrentStreams?: Array<{ participantId: string; content: string; character: CharacterData | undefined }>
  /** Whether to show the floating jump-to-bottom button (reader has scrolled up). */
  showScrollToBottom?: boolean
  /** Click handler for the jump-to-bottom button. */
  onScrollToBottom?: () => void
  /** Measures the messages viewport (`.qt-chat-messages-viewport`) for the Call Board's room. */
  viewportRef?: (node: HTMLElement | null) => void
  /**
   * The Call Board, in board mode (null in inline mode). The render-items are
   * then `buildBoardRenderItems`'s: notices ride on their anchor's item and
   * are drawn in the board cell of its row.
   */
  board?: (CallBoardCellState & { toggleCollapsed: () => void }) | null
}

export function VirtualizedMessageList({
  messages,
  renderItems,
  onToggleGreenRoom,
  virtualizer,
  messagesContainerRef,
  messagesEndRef,
  editingMessageId,
  editContent,
  viewSourceMessageIds,
  expandedSystemMessageIds,
  onToggleSystemMessageExpanded,
  swipeStates,
  onSwitchSwipe,
  chatSettings,
  roleplayRenderingPatterns,
  roleplayDialogueDetection,
  isMultiChar,
  participantData,
  turnState,
  streaming,
  streamingContent,
  waitingForResponse,
  chatId,
  regeneration,
  turnError = null,
  onRegenerate,
  messageActions,
  setEditContent,
  onOverrideDangerFlag,
  conciergeRetry,
  onReattribute,
  onImageClick,
  onSaveImage,
  fetchChat,
  messagesWithLogs,
  onViewLLMLogs,
  streamingToolBatches,
  getRespondingCharacter,
  shouldShowAvatars,
  getFirstCharacter,
  getMessageAvatar,
  participantNames,
  announcerNames,
  currentUserId,
  userParticipantIdSet,
  isDangerousChat = false,
  conciergeDisplay,
  showThinking = false,
  thinkingCollapsedByDefault = true,
  streamingReasoning = '',
  concurrentStreams = [],
  showScrollToBottom = false,
  onScrollToBottom,
  viewportRef,
  board = null,
}: VirtualizedMessageListProps) {
  // Measure rows on a microtask rather than during commit — measuring inline
  // makes the virtualizer call `flushSync` from a ref callback, which React
  // refuses (and warns about) while it is already rendering. See the hook.
  const measureRow = useDeferredMeasureRef(virtualizer)

  // Scene-close dividers: each close sits after the row holding the message it
  // closed through.
  const sceneClose = useSceneCloseContext()
  // On the Call Board a close that ended on a notice is drawn above its
  // anchor's chat cell (the notice came first); one that ended on the anchor's
  // own message is drawn below it, as in inline mode.
  const { dividersByItem, dividersBeforeByItem } = useMemo(() => {
    const after = new Map<string, SceneCloseView[]>()
    const before = new Map<string, SceneCloseView[]>()
    if (!sceneClose || sceneClose.closes.length === 0) return { dividersByItem: after, dividersBeforeByItem: before }
    const byMessage = closeDividersByMessage(sceneClose.closes, messages)
    for (const item of renderItems) {
      const own = item.kind === 'message' ? [item.message.id] : renderItemMessageIds(item)
      const found = own.flatMap(id => byMessage.get(id) ?? [])
      if (found.length > 0) after.set(item.id, found)
      if (item.kind === 'message') {
        const fromNotices = renderItemNotices(item).flatMap(n => byMessage.get(n.message.id) ?? [])
        if (fromNotices.length > 0) before.set(item.id, fromNotices)
      }
    }
    return { dividersByItem: after, dividersBeforeByItem: before }
  }, [sceneClose, messages, renderItems])
  const drawDividers = (closes: SceneCloseView[] | undefined) => {
    if (!closes || !sceneClose) return null
    return closes.map(close => (
      <SceneCloseDivider
        key={close.id}
        close={close}
        characterNames={sceneClose.characterNames}
        onRemove={sceneClose.onRemoveClose}
      />
    ))
  }
  const dividersAfter = (itemId: string) => drawDividers(dividersByItem.get(itemId))

  // Resolve per-message character from participantData, falling back to first character
  const getCharacterForMessage = (message: Message): CharacterData | undefined => {
    if (message.participantId) {
      const participant = participantData.find(p => p.id === message.participantId)
      if (participant?.character) {
        return participant.character as CharacterData
      }
    }
    return getFirstCharacter() ?? undefined
  }

  // A Call Board entry's collapse button (in its action bar) closes the entry,
  // holding its header in place like a press on the header would.
  const toggleNotice = board?.toggleNotice
  const closeNotice = useCallback((messageId: string) => {
    const header = document.getElementById(`message-${messageId}`)
    if (header && toggleNotice) toggleNotice(messageId, header)
  }, [toggleNotice])

  /** One message drawn by `MessageRow`: a row of the chat column, or the body of a Call Board entry. */
  const renderMessageRow = (message: Message, messageIndex: number, presentation: 'chat' | 'board') => {
    const isEditing = editingMessageId === message.id
    const swipeState = message.swipeGroupId ? swipeStates[message.swipeGroupId] : null
    const showResendButton = messageActions.canResendMessage(message.id)
    const messageAvatar = shouldShowAvatars() ? getMessageAvatar(message) : null
    return (
      <MessageRow
        message={message}
        messageIndex={messageIndex}
        isEditing={isEditing}
        editContent={editContent}
        editImpact={isEditing ? messageActions.editImpact : null}
        regenerateMemoriesOnSave={messageActions.regenerateMemoriesOnSave}
        viewSourceMessageIds={viewSourceMessageIds}
        isSystemMessageCollapsed={
          // Same rule that packs chip groups, so an always-expanded
          // announcement (Carina, mail, Pascal, established fact) never
          // falls back to MessageRow's collapsed chip. On the Call Board an
          // entry's body is always the expanded announcement.
          presentation === 'chat' && isCollapsedAnnouncement(message, expandedSystemMessageIds)
        }
        onToggleSystemMessageExpanded={presentation === 'board' ? closeNotice : onToggleSystemMessageExpanded}
        presentation={presentation}
        swipeState={swipeState}
        showResendButton={showResendButton}
        turnError={showResendButton && turnError ? turnError.message : null}
        shouldShowAvatars={shouldShowAvatars()}
        messageAvatar={messageAvatar}
        renderingPatterns={roleplayRenderingPatterns}
        dialogueDetection={roleplayDialogueDetection}
        forceRender={messageIndex >= messages.length - 5}
        isMultiChar={isMultiChar}
        participantData={participantData}
        turnState={turnState}
        streaming={streaming}
        waitingForResponse={waitingForResponse}
        tokenDisplaySettings={chatSettings?.tokenDisplaySettings}
        conciergeDisplay={conciergeDisplay}
        onOverrideDangerFlag={onOverrideDangerFlag}
        conciergeRetry={conciergeRetry}
        character={getCharacterForMessage(message)}
        chatId={chatId}
        onEditStart={messageActions.startEdit}
        onEditSave={messageActions.saveEdit}
        onEditCancel={messageActions.cancelEdit}
        onEditChange={setEditContent}
        onRegenerateMemoriesChange={messageActions.setRegenerateMemoriesOnSave}
        onToggleSourceView={messageActions.toggleSourceView}
        onDelete={messageActions.deleteMessage}
        onGenerateSwipe={onRegenerate}
        regeneration={regeneration?.messageId === message.id ? regeneration : null}
        onSwitchSwipe={onSwitchSwipe}
        onCopyContent={messageActions.copyMessageContent}
        onResend={messageActions.resendMessage}
        onImageClick={onImageClick}
        onSaveImage={onSaveImage}
        onReattribute={onReattribute}
        hasLLMLogs={messagesWithLogs.has(message.id)}
        onViewLLMLogs={onViewLLMLogs}
        onCourierTurnSettled={fetchChat}
        attachedToolMessages={message.attachedToolMessages}
        showThinking={showThinking}
        thinkingCollapsedByDefault={thinkingCollapsedByDefault}
        participantNames={participantNames}
        announcerNames={announcerNames}
        currentUserId={currentUserId}
        isOverheardWhisper={
          !!(message.targetParticipantIds?.length) &&
          // Staff whispers (Pascal, the Commonplace Book, …) are
          // surfaced to the operator on purpose — see the visibility
          // rule in SalonView. Dimming what we deliberately showed
          // them to read would undercut the reason we showed it. They
          // keep the whisper border and "whispered" label, so the
          // privacy status stays legible without the 0.6 opacity.
          // An announcement the operator wrote themselves is not
          // overheard by definition — they are its author.
          !message.systemSender &&
          !isOperatorAuthoredAnnouncement(message) &&
          !!(userParticipantIdSet) &&
          !(message.participantId && userParticipantIdSet.has(message.participantId)) &&
          !message.targetParticipantIds.some(id => userParticipantIdSet.has(id))
        }
        isDangerousChat={isDangerousChat}
      />
    )
  }

  const renderNoticeBody = (notice: NoticeEntry) => renderMessageRow(notice.message, notice.messageIndex, 'board')

  /** Whose message a stack of notices precedes, for its label. */
  const anchorNameFor = (item: RenderItem): string | null => {
    if (item.kind !== 'message') return null
    const message = item.message
    if (message.systemSender) return getAnnouncementSenderName(message, announcerNames)
    if (message.role === 'TOOL') return 'the tool'
    return getMessageAvatar(message)?.name ?? (message.role === 'USER' ? 'the operator' : 'the next speaker')
  }

  /**
   * One virtual row. In board mode it is a two-cell grid: the Call Board cell
   * first in the DOM (drawn in the right-hand column), then the chat cell, so
   * the reading order is the announcements, then the message they precede.
   */
  const renderVirtualRow = (virtualRow: VirtualItem, item: RenderItem, main: ReactNode) => (
    <div
      key={item.id}
      data-index={virtualRow.index}
      ref={measureRow}
      className={board ? 'qt-call-board-row' : undefined}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        transform: `translateY(${virtualRow.start}px)`,
      }}
    >
      {board ? (
        <>
          <CallBoardCell
            anchorId={item.id}
            anchorName={anchorNameFor(item)}
            notices={renderItemNotices(item)}
            board={board}
            chatId={chatId}
            renderBody={renderNoticeBody}
            participantNames={participantNames}
            announcerNames={announcerNames}
            currentUserId={currentUserId}
          />
          <div className="qt-call-board-row-main">
            {drawDividers(dividersBeforeByItem.get(item.id))}
            {main}
            {dividersAfter(item.id)}
          </div>
        </>
      ) : (
        <>
          {main}
          {dividersAfter(item.id)}
        </>
      )}
    </div>
  )

  /** Content outside the virtualizer (the streaming bubbles) keeps the message track's width. */
  const onMessageTrack = (content: ReactNode) =>
    board ? (
      <div className="qt-call-board-row">
        <div className="qt-call-board-cell" />
        <div className="qt-call-board-row-main">{content}</div>
      </div>
    ) : content

  const scrollerClass = [
    'qt-chat-messages',
    board ? 'qt-chat-messages-with-board' : '',
    board?.collapsed ? 'qt-chat-messages-board-collapsed' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className="qt-chat-messages-viewport" ref={viewportRef}>
    <div className={scrollerClass} ref={messagesContainerRef}>
      {board && <CallBoardHeader collapsed={board.collapsed} onToggle={board.toggleCollapsed} />}
      <div className="qt-chat-messages-list">
        {/* Virtualized messages rendering */}
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const item = renderItems[virtualRow.index]
            if (!item) return null

            // A docked Green Room — the record of an opening or a watched join,
            // at the head of its part of the conversation. UI only.
            if (item.kind === 'green-room') {
              return renderVirtualRow(
                virtualRow,
                item,
                <GreenRoomPanel state={item.room} onToggle={onToggleGreenRoom} />,
              )
            }

            // Board mode: notices that no message follows yet. The chat cell is empty.
            if (item.kind === 'notice-tail') {
              return renderVirtualRow(virtualRow, item, null)
            }

            // Packed run of consecutive collapsed announcements — one virtual row
            // of flex-wrapping chips (inline mode only).
            if (item.kind === 'announcement-group') {
              return renderVirtualRow(
                virtualRow,
                item,
                <AnnouncementGroup
                  members={item.members}
                  chatId={chatId}
                  onToggleSystemMessageExpanded={onToggleSystemMessageExpanded}
                  participantNames={participantNames}
                  announcerNames={announcerNames}
                  currentUserId={currentUserId}
                />,
              )
            }

            const message = item.message
            const messageIndex = item.messageIndex

            if (message.role === 'TOOL') {
              // Resolve which author heads this standalone tool card. A
              // user-initiated (composer) run wears the operator's face; a
              // character-initiated run borrows the calling character by
              // position. See resolveToolRowAttributionMessage (Bug 29).
              const messageForAvatar = resolveToolRowAttributionMessage(message, messageIndex, messages)
              const avatarData = getMessageAvatar(messageForAvatar)
              const headerAvatar = avatarData
                ? {
                    name: avatarData.name,
                    avatarUrl: avatarData.avatarUrl ?? null,
                    defaultImage: avatarData.defaultImage ?? null,
                  }
                : null
              return renderVirtualRow(
                virtualRow,
                item,
                <ToolMessage
                  message={message}
                  character={getCharacterForMessage(messageForAvatar)}
                  headerAvatar={headerAvatar}
                  onImageClick={onImageClick}
                  onTryUncensored={conciergeRetry?.onRetryPicture}
                />,
              )
            }

            return renderVirtualRow(virtualRow, item, renderMessageRow(message, messageIndex, 'chat'))
          })}
        </div>

        {onMessageTrack(
          <>
            {/* Streaming message — in-progress tool calls nest inside this bubble */}
            <StreamingMessage
              streaming={streaming}
              streamingContent={streamingContent}
              waitingForResponse={waitingForResponse}
              respondingCharacter={getRespondingCharacter()}
              renderingPatterns={roleplayRenderingPatterns}
              dialogueDetection={roleplayDialogueDetection}
              shouldShowAvatars={shouldShowAvatars()}
              isDangerousChat={isDangerousChat}
              streamingToolBatches={streamingToolBatches}
              streamingReasoning={showThinking ? streamingReasoning : ''}
              thinkingCollapsedByDefault={thinkingCollapsedByDefault}
            />

            {/* Storyteller "all at once": overlapping speech, a bubble per speaker */}
            {concurrentStreams.map((stream) => (
              <StreamingMessage
                key={`concurrent-${stream.participantId}`}
                streaming={stream.content.length > 0}
                streamingContent={stream.content}
                waitingForResponse={stream.content.length === 0}
                respondingCharacter={stream.character}
                renderingPatterns={roleplayRenderingPatterns}
                dialogueDetection={roleplayDialogueDetection}
                shouldShowAvatars={shouldShowAvatars()}
                isDangerousChat={isDangerousChat}
                streamingToolBatches={[]}
                streamingReasoning=""
                thinkingCollapsedByDefault={thinkingCollapsedByDefault}
              />
            ))}
          </>,
        )}

        <div ref={messagesEndRef} />
      </div>
    </div>

      {showScrollToBottom && (
        <button
          type="button"
          className="qt-chat-scroll-to-bottom"
          onClick={onScrollToBottom}
          aria-label="Jump to latest message"
          title="Jump to latest message"
        >
          <Icon name="chevron-down" className="w-5 h-5" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
