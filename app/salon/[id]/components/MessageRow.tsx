'use client'

import { isEstablishedFactAnnouncement, isEstablishedFactSeatLine } from '@/lib/chat/established-fact'
import { memo, useMemo } from 'react'
import { Icon } from '@/components/ui/icon'
import LazyMessageContent from '@/components/chat/LazyMessageContent'
import ToolMessage from '@/components/chat/ToolMessage'
import { DangerFlagBadge } from '@/components/chat/DangerFlagBadge'
import { DangerContentWrapper } from '@/components/chat/DangerContentWrapper'
import { TerminalEmbed } from '@/components/terminal/TerminalEmbed'
import { getAnnouncementAccentClasses } from './system-message-labels'
import { AnnouncementChip, AnnouncementBarContents } from './AnnouncementChip'
import { CourierBubble } from './CourierBubble'
import { TerminalDialogLauncher } from './TerminalDialogLauncher'
import { buildInterleavedLayout, resolveReasoningSegments } from '../intersperse-reasoning'
import { resolveWhisperTargetLabel } from '../whisper-visibility'
import { ThinkingBlock } from '@/components/chat/ThinkingBlock'
import MessageContent from '@/components/chat/MessageContent'
import { useChatMentions } from '@/hooks/useChatMentions'
import type { MentionChipData } from '@/components/chat/MentionChip'
import { assignMentionsToRuns } from '@/lib/chat/mention-markers'
import { QuillAnimation } from '@/components/chat/QuillAnimation'
import { MessageDesktopAvatar } from './message-row/MessageDesktopAvatar'
import { MessageActionBar } from './message-row/MessageActionBar'
import { MessageEditor } from './message-row/MessageEditor'
import type { EditImpactState } from '../hooks/useMessageActions'
import { getImageAttachments, resolveMessageDiagramStyle } from './message-row/helpers'
import { HiddenImageTile, useImagesHidden } from '@/components/quick-hide/images-hidden-context'
import type { MessageAvatarInfo } from './message-row/types'
import type { Message, TokenDisplaySettings, ConciergeSettings, CharacterData } from '@/components/chat/types'
import type { RegenerationState } from '../hooks/useRegeneration'
import { isLanternBackgroundRefusal, type ConciergeRetryHandlers } from '../concierge-retry'
import type { TurnState } from '@/lib/chat/turn-manager'
import type { ParticipantData } from '@/lib/chat/turn-manager/types'
import type { RenderingPattern, DialogueDetection } from '@/lib/schemas/template.types'
import type { SalonRowRole } from '@/lib/themes/hooks/salon'

const TERMINAL_SESSION_ID_RE = /<!--\s*terminalSessionId:([0-9a-f-]+)\s*-->/i

function extractTerminalSessionId(content: string | null | undefined): string | null {
  if (!content) return null
  const m = content.match(TERMINAL_SESSION_ID_RE)
  return m ? m[1] : null
}

/**
 * The `data-role` a message row carries: who, in kind, wrote it. Staff
 * announcements are `staff` whatever their stored role; never an id.
 */
function messageRowRole(message: Pick<Message, 'role' | 'systemSender'>): SalonRowRole {
  if (message.systemSender) return 'staff'
  if (message.role === 'USER') return 'user'
  if (message.role === 'TOOL') return 'tool'
  return 'assistant'
}

interface MessageRowProps {
  message: Message
  /**
   * Read only by the memo comparator below, as are `isMultiChar`, `turnState`,
   * `streaming` and `waitingForResponse`: the row draws none of them, but a
   * change in any re-renders it (see the comparator's note).
   */
  messageIndex: number
  isEditing: boolean
  editContent: string
  /** The open editor's check of what the edit disturbs (only read while editing). */
  editImpact?: EditImpactState | null
  /** Regenerate the memories the old text formed, on save. */
  regenerateMemoriesOnSave?: boolean
  viewSourceMessageIds: Set<string>
  swipeState: { current: number; total: number } | null
  showResendButton: boolean
  /**
   * Why the last send got no reply, when this is the line Resend is offered
   * on (the inline turn error); null everywhere else.
   */
  turnError?: string | null
  shouldShowAvatars: boolean
  messageAvatar: MessageAvatarInfo | null
  /** Patterns for styling roleplay text in message content */
  renderingPatterns?: RenderingPattern[]
  /** Optional dialogue detection for paragraph-level styling */
  dialogueDetection?: DialogueDetection | null
  /** Force immediate render (skip lazy loading) - use for last few messages */
  forceRender?: boolean
  isMultiChar: boolean
  participantData: ParticipantData[]
  turnState: TurnState
  streaming: boolean
  waitingForResponse: boolean
  /** Token display settings */
  tokenDisplaySettings?: TokenDisplaySettings
  /**
   * How the Concierge shows flagged content. The list passes the plain
   * display (SHOW, no badges) when the Concierge is off duty.
   */
  conciergeDisplay?: ConciergeSettings['display']
  /** Callback to override danger flags on a message */
  onOverrideDangerFlag?: (messageId: string) => void
  /**
   * The Concierge's "Try uncensored" handlers. Absent on a Locked chat, which
   * hides every such button.
   */
  conciergeRetry?: ConciergeRetryHandlers
  /** Whether this message has LLM logs available */
  hasLLMLogs?: boolean
  /** Callback to view LLM logs */
  onViewLLMLogs?: (messageId: string) => void
  /** Character data for tool messages */
  character?: CharacterData
  /** Chat ID for terminal embed rendering */
  chatId?: string

  // Callbacks
  onEditStart: (message: Message) => void
  onEditSave: (messageId: string) => void
  onEditCancel: () => void
  onEditChange: (content: string) => void
  onRegenerateMemoriesChange?: (value: boolean) => void
  onToggleSourceView: (messageId: string) => void
  onDelete: (messageId: string) => void
  onGenerateSwipe: (messageId: string) => void
  onSwitchSwipe: (swipeGroupId: string, direction: 'prev' | 'next') => void
  onCopyContent: (content: string) => void
  onResend: (message: Message) => void
  onImageClick: (filepath: string, filename: string, fileId?: string) => void
  /**
   * Open the Save Image dialog for one of the message's image attachments.
   * Fired by the per-message save toolbar button. When omitted, the button
   * is hidden.
   */
  onSaveImage?: (messageId: string, attachmentId: string) => void
  onReattribute?: (messageId: string) => void
  /** Mapping of participant IDs to display names for whisper labels */
  participantNames?: Record<string, string>
  /** Character id → name, for naming a Staff bar's `customAnnouncer` */
  announcerNames?: Record<string, string>
  /** The operator's own userId — a private user-initiated run whispers to it,
   * so the whisper label resolves it to "you" rather than "unknown" (Bug 30). */
  currentUserId?: string | null
  /** Whether this message is a whisper being shown via "show all" and the user is not sender/target */
  isOverheardWhisper?: boolean
  /** Whether the Concierge has flagged this chat as dangerous */
  isDangerousChat?: boolean
  /** True for Staff-authored messages that should render as a thin collapsed bar */
  isSystemMessageCollapsed?: boolean
  /** Toggle the collapsed state of a system-authored message */
  onToggleSystemMessageExpanded?: (messageId: string) => void
  /** Callback fired after a Courier placeholder is resolved or cancelled — triggers a chat refetch. */
  onCourierTurnSettled?: () => void
  /** Character-initiated TOOL result rows folded into this assistant message
   * (see group-tool-messages.ts). Rendered as embedded blocks below the prose. */
  attachedToolMessages?: Message[]
  /** Resolved per-chat thinking visibility (chat.showThinking ?? global default).
   * When false, reasoning blocks are omitted entirely. DISPLAY ONLY. */
  showThinking?: boolean
  /** Whether thinking blocks start collapsed (global default). */
  thinkingCollapsedByDefault?: boolean
  /**
   * Set only on the one message currently being re-rolled. While it is here the
   * row shows the regeneration instead of its own settled content: the old line
   * dimmed under a "Regenerating..." plate, then the new one as it streams.
   */
  regeneration?: RegenerationState | null
  /**
   * Where the row is drawn. `chat` (the default) is a row of the chat column.
   * `board` is the body of an open Call Board entry: no avatar, no Staff bar
   * header (the entry's own header is above it), no `id` (the header carries
   * `message-<id>`), and an Ariel terminal opens in a dialog rather than
   * mounting in the narrow column.
   */
  presentation?: 'chat' | 'board'
}

function MessageRowInner({
  message,
  isEditing,
  editContent,
  editImpact = null,
  regenerateMemoriesOnSave = true,
  viewSourceMessageIds,
  swipeState,
  showResendButton,
  turnError = null,
  shouldShowAvatars,
  messageAvatar,
  renderingPatterns,
  dialogueDetection,
  forceRender = false,
  participantData,
  tokenDisplaySettings,
  conciergeDisplay,
  onOverrideDangerFlag,
  conciergeRetry,
  hasLLMLogs,
  onViewLLMLogs,
  character,
  chatId,
  onEditStart,
  onEditSave,
  onEditCancel,
  onEditChange,
  onRegenerateMemoriesChange,
  onToggleSourceView,
  onDelete,
  onGenerateSwipe,
  onSwitchSwipe,
  onCopyContent,
  onResend,
  onImageClick,
  onSaveImage,
  onReattribute,
  participantNames,
  announcerNames,
  currentUserId,
  isOverheardWhisper = false,
  isDangerousChat = false,
  isSystemMessageCollapsed = false,
  onCourierTurnSettled,
  onToggleSystemMessageExpanded,
  attachedToolMessages,
  showThinking = false,
  thinkingCollapsedByDefault = true,
  regeneration = null,
  presentation = 'chat',
}: MessageRowProps) {
  const onBoard = presentation === 'board'
  const imagesHidden = useImagesHidden()
  // Name chips: absent characters whose first mention in the chat is here,
  // then Atlas things. People come first, so a person's chip wins a run the
  // two would share (the marker pass never marks inside a marked run).
  const personMentions = useChatMentions('absent', chatId, message.id)
  const thingMentions = useChatMentions('atlas', chatId, message.id)
  const mentions = useMemo<ReadonlyArray<MentionChipData>>(
    () => (thingMentions.length === 0 ? personMentions : [...personMentions, ...thingMentions]),
    [personMentions, thingMentions],
  )
  const isWhisper = !!(message.targetParticipantIds && message.targetParticipantIds.length > 0)
  // Diagrams are drawn in their author's hand (see resolveMessageDiagramStyle).
  const diagramStyle = useMemo(
    () => resolveMessageDiagramStyle(message, participantData),
    [message, participantData],
  )

  // Silent message styling is based solely on the persisted flag set when the message
  // was generated — NOT the participant's current status. Changing a character to silent
  // should not retroactively restyle their old messages.
  const isSilentMessage = !!message.isSilentMessage
  // Deus Ex Machina: an operator line posted as established fact wears a
  // ribbon; a machine-delivered fact renders as a full-width band, no avatar.
  const isFactSeatLine = isEstablishedFactSeatLine(message)
  const isFactBand = isEstablishedFactAnnouncement(message)

  const messageRowClasses = ['qt-chat-message-row']
  if (message.role === 'USER') {
    messageRowClasses.push('qt-chat-message-row-user')
  } else {
    messageRowClasses.push('qt-chat-message-row-assistant')
  }
  if (isFactBand) messageRowClasses.push('qt-chat-established-fact-row')
  // Theme hooks (lib/themes/hooks/salon.ts): the class above says user or
  // not; data-role tells a Staff announcement and a tool row from a
  // character's line, and data-staff names the Staff member who posted it.
  const rowHookAttributes = {
    'data-role': messageRowRole(message),
    'data-staff': message.systemSender ?? undefined,
  }

  // "Not Dangerous" overrides a flag; only flags still standing blur or
  // collapse the message. The chips themselves stay (struck through) as the
  // record that the message was once flagged.
  const hasDangerFlags = !!message.dangerFlags && message.dangerFlags.length > 0
  const hasStandingDangerFlags = !!message.dangerFlags?.some(f => !f.userOverridden)
  const dangerDisplayMode = hasStandingDangerFlags && conciergeDisplay?.mode
    ? conciergeDisplay.mode
    : 'SHOW'
  const showDangerBadges = hasDangerFlags && conciergeDisplay?.showWarningBadges !== false

  // Character-initiated tool calls folded into this assistant message
  // (group-tool-messages.ts) and reasoning ("thinking") segments are spliced
  // into the prose at the offsets they fired, merged into one stream ordered by
  // (anchorOffset, seq). Source view shows the raw body, so it skips
  // interspersing and renders every folded call in the trailing block instead.
  // Reasoning is included only when the chat's thinking-visibility is on.
  const attachedTools = attachedToolMessages ?? []
  const isSourceView = viewSourceMessageIds.has(message.id)
  const reasoningSegments = (showThinking && !isSourceView) ? resolveReasoningSegments(message) : []
  const toolLayout = (attachedTools.length > 0 || reasoningSegments.length > 0) && !isSourceView
    ? buildInterleavedLayout(message.content, attachedTools, reasoningSegments)
    : null
  const trailingTools = isSourceView ? attachedTools : (toolLayout?.trailingTools ?? [])
  // Prose split around tool calls renders in runs; each chip goes to the first
  // run that names it.
  const partMentions = useMemo(
    () => (toolLayout ? assignMentionsToRuns(toolLayout.parts.map(p => (p.kind === 'text' ? p.text : null)), mentions) : null),
    [toolLayout, mentions],
  )

  // The Courier: pending placeholder for a manual / clipboard turn. Render
  // a special bubble with the Markdown blob, copy button, attachment links,
  // and a paste-back textarea. Skip the normal action bar, edit, source-view,
  // and danger-flag chrome.
  if (message.pendingExternalPrompt) {
    const courierName = messageAvatar?.name || 'this character'
    return (
      <div
        id={`message-${message.id}`}
        data-message-id={message.id}
        className={messageRowClasses.concat(['qt-chat-message-row-courier']).join(' ')}
        {...rowHookAttributes}
      >
        {message.role === 'ASSISTANT' && shouldShowAvatars && messageAvatar && (
          <MessageDesktopAvatar
            messageAvatar={messageAvatar}
            dangerous={isDangerousChat}
            badge={{ provider: message.provider, modelName: message.modelName, routeTrail: message.routeTrail }}
            chatId={chatId}
            onImageClick={onImageClick}
          />
        )}
        <div className="qt-chat-message-body group">
          <div className="chat-message qt-chat-message-assistant">
            <CourierBubble
              chatId={chatId || ''}
              message={message}
              characterName={courierName}
              onResolved={() => onCourierTurnSettled?.()}
              onCancelled={() => onCourierTurnSettled?.()}
            />
          </div>
        </div>
      </div>
    )
  }

  if (isSystemMessageCollapsed && message.systemSender && onToggleSystemMessageExpanded) {
    // Defensive fallback: collapsed announcements normally render packed into an
    // AnnouncementGroup (see VirtualizedMessageList) and don't reach MessageRow.
    // The chip itself owns the id/data-message-id scroll anchor, so the wrapper
    // omits them to avoid a duplicate id.
    return (
      <div className={messageRowClasses.join(' ')} {...rowHookAttributes}>
        <AnnouncementChip
          message={message}
          chatId={chatId}
          onToggleExpanded={onToggleSystemMessageExpanded}
          participantNames={participantNames}
          announcerNames={announcerNames}
          currentUserId={currentUserId}
        />
      </div>
    )
  }

  return (
    <div
      id={onBoard ? undefined : `message-${message.id}`}
      data-message-id={onBoard ? undefined : message.id}
      className={messageRowClasses.join(' ')}
      {...rowHookAttributes}
    >
      {/* Desktop avatar - assistant (left side). An established-fact band has
          no speaker, so no avatar; nor has a Call Board entry. */}
      {message.role === 'ASSISTANT' && shouldShowAvatars && messageAvatar && !isFactBand && !onBoard && (
        <MessageDesktopAvatar
          messageAvatar={messageAvatar}
          dangerous={isDangerousChat}
          badge={{ provider: message.provider, modelName: message.modelName, routeTrail: message.routeTrail }}
          chatId={chatId}
          onImageClick={onImageClick}
        />
      )}
      <div className="qt-chat-message-body group">
        {message.systemSender && !isEditing && onToggleSystemMessageExpanded && !onBoard && (() => {
          // A Pascal roll wears its outcome state on the bar's leading edge.
          const accent = getAnnouncementAccentClasses(message)
          return (
            <button
              type="button"
              onClick={() => onToggleSystemMessageExpanded(message.id)}
              className={`qt-chat-system-bar qt-chat-system-bar-expanded${accent ? ` ${accent}` : ''}`}
              aria-expanded={true}
            >
              <AnnouncementBarContents
                message={message}
                expanded
                participantNames={participantNames}
                announcerNames={announcerNames}
                currentUserId={currentUserId}
              />
            </button>
          )
        })()}
        <div
          className={`chat-message ${
            message.role === 'USER'
              ? 'qt-chat-message-user'
              : 'qt-chat-message-assistant'
          }${isWhisper ? ' qt-chat-message-whisper' : ''}${isOverheardWhisper ? ' qt-chat-message-whisper-overheard' : ''}${isSilentMessage ? ' qt-chat-message-silent' : ''}${isFactBand ? ' qt-chat-established-fact-band' : ''}${regeneration ? ' qt-chat-message-regenerating' : ''}`}
          aria-busy={regeneration ? true : undefined}
        >
          {isEditing ? (
            <MessageEditor
              messageId={message.id}
              content={editContent}
              onChange={onEditChange}
              onSave={onEditSave}
              onCancel={onEditCancel}
              impact={editImpact}
              regenerateMemories={regenerateMemoriesOnSave}
              onRegenerateMemoriesChange={(value) => onRegenerateMemoriesChange?.(value)}
            />
          ) : (
            <>
              {/* Whisper label */}
              {isWhisper && (
                <div className="qt-chat-whisper-label">
                  whispered to {message.targetParticipantIds!.map(
                    id => resolveWhisperTargetLabel(id, participantNames, currentUserId)
                  ).join(', ')}
                  {isOverheardWhisper && ' (overheard)'}
                </div>
              )}
              {/* Silent mode label */}
              {isSilentMessage && !isWhisper && (
                <div className="qt-chat-silent-label">
                  silent — inner thoughts and actions only
                </div>
              )}
              {/* Deus Ex Machina ribbon: this line was posted as established fact */}
              {isFactSeatLine && (
                <div className="qt-chat-message-established-fact">
                  Deus Ex Machina — established as fact
                </div>
              )}
              {/* A line being re-rolled shows the regeneration in place of its
                  own settled content: the old text dimmed under a plate that
                  says so, and — from the first token — the new text instead.
                  The rest of the bubble (attachments, folded tool blocks) is
                  left standing; it belongs to the line and the post-stream
                  refetch reconciles it. */}
              {regeneration ? (
                <div className="qt-chat-regenerating">
                  {regeneration.stage === 'preparing' ? (
                    <>
                      <div className="qt-chat-regenerating-original" aria-hidden="true">
                        <LazyMessageContent
                          content={message.content}
                          renderingPatterns={renderingPatterns}
                          dialogueDetection={dialogueDetection}
                          forceRender
                          diagramStyle={diagramStyle}
                        />
                      </div>
                      <div className="qt-chat-regenerating-plate" role="status" aria-live="polite">
                        <QuillAnimation size="sm" label={null} />
                        <span className="qt-chat-regenerating-plate-text">Regenerating...</span>
                      </div>
                    </>
                  ) : (
                    <>
                      {showThinking && regeneration.reasoning.trim().length > 0 && (
                        <ThinkingBlock
                          content={regeneration.reasoning}
                          streaming
                          collapsedByDefault={thinkingCollapsedByDefault}
                          renderingPatterns={renderingPatterns}
                          dialogueDetection={dialogueDetection}
                        />
                      )}
                      {/* Not LazyMessageContent: this content changes every
                          frame, and the lazy wrapper's whole purpose is to
                          avoid re-rendering settled prose. */}
                      <MessageContent
                        content={regeneration.content}
                        renderingPatterns={renderingPatterns}
                        dialogueDetection={dialogueDetection}
                        diagrams={{ style: diagramStyle, streaming: true }}
                      />
                      <QuillAnimation size="sm" className="inline-block ml-2 qt-text-secondary" />
                    </>
                  )}
                </div>
              ) : (
              <DangerContentWrapper displayMode={dangerDisplayMode}>
                {isSourceView ? (
                  <div className="qt-code-block whitespace-pre-wrap break-words overflow-auto max-h-96">
                    {message.content}
                  </div>
                ) : toolLayout ? (
                  /* Character-initiated tool calls spliced into the prose at the
                     point they were invoked. Each prose run renders on its own
                     (no server-pre-rendered HTML) so per-run Markdown stays
                     well-formed. Calls with no usable anchor fall through to the
                     trailing block below. */
                  toolLayout.parts.map((part, idx) =>
                    part.kind === 'text' ? (
                      <LazyMessageContent
                        key={`seg-${idx}`}
                        content={part.text}
                        renderingPatterns={renderingPatterns}
                        dialogueDetection={dialogueDetection}
                        forceRender={forceRender}
                        mentions={partMentions?.[idx]}
                        diagramStyle={diagramStyle}
                      />
                    ) : part.kind === 'reasoning' ? (
                      <ThinkingBlock
                        key={`reasoning-${idx}`}
                        content={part.content}
                        collapsedByDefault={thinkingCollapsedByDefault}
                        renderingPatterns={renderingPatterns}
                        dialogueDetection={dialogueDetection}
                      />
                    ) : (
                      <div
                        key={`tools-${idx}`}
                        className={`qt-chat-message-tools${toolLayout.parts[idx + 1]?.kind === 'text' ? ' qt-chat-message-tools-before-prose' : ''}`}
                      >
                        {part.messages.map((toolMessage) => (
                          <ToolMessage
                            key={toolMessage.id}
                            embedded
                            message={toolMessage}
                            character={character}
                            onImageClick={onImageClick}
                            onTryUncensored={conciergeRetry?.onRetryPicture}
                          />
                        ))}
                      </div>
                    )
                  )
                ) : (
                  <LazyMessageContent content={message.content} renderingPatterns={renderingPatterns} dialogueDetection={dialogueDetection} forceRender={forceRender} renderedHtml={message.renderedHtml} mentions={mentions} diagramStyle={diagramStyle} />
                )}
              </DangerContentWrapper>
              )}
              {/* Terminal embed for ariel session-opened messages */}
              {message.systemSender === 'ariel' && message.systemKind === 'session-opened' && chatId && (() => {
                const terminalSessionId = extractTerminalSessionId(message.content)
                if (!terminalSessionId) return null
                return (
                  <div className="mt-2">
                    {onBoard
                      ? <TerminalDialogLauncher sessionId={terminalSessionId} chatId={chatId} />
                      : <TerminalEmbed sessionId={terminalSessionId} chatId={chatId} />}
                  </div>
                )
              })()}
              {/* The Lantern's painter refused the backdrop: offer the
                  uncensored desk (hidden on a Locked chat). */}
              {conciergeRetry && isLanternBackgroundRefusal(message) && (
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => conciergeRetry.onRetryBackground(message.id)}
                    className="qt-button qt-button-secondary qt-button-sm"
                  >
                    Try uncensored
                  </button>
                </div>
              )}
              {/* Danger flag badges */}
              {showDangerBadges && message.dangerFlags && (
                <DangerFlagBadge
                  dangerFlags={message.dangerFlags}
                  onOverride={onOverrideDangerFlag ? () => onOverrideDangerFlag(message.id) : undefined}
                />
              )}
              {/* Image attachment thumbnails */}
              {getImageAttachments(message).length > 0 && (
                <div className="qt-chat-attachment-list">
                  {getImageAttachments(message).map((attachment) => (
                    <button
                      key={attachment.id}
                      onClick={() => onImageClick(
                        attachment.filepath.startsWith('/') ? attachment.filepath : `/${attachment.filepath}`,
                        attachment.filename,
                        attachment.id
                      )}
                      type="button"
                      className="qt-button qt-chat-attachment-button"
                    >
                      {imagesHidden ? (
                        <span className="qt-chat-attachment-image block w-20 h-20">
                          <HiddenImageTile label={attachment.filename} />
                        </span>
                      ) : (
                        <img
                          src={`/${attachment.filepath.startsWith('/') ? attachment.filepath.slice(1) : attachment.filepath}`}
                          alt={attachment.filename}
                          width={80}
                          height={80}
                          className="qt-chat-attachment-image"
                        />
                      )}
                      <div className="qt-chat-attachment-overlay">
                        <Icon name="zoom-in" />
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {/* Tool calls without a usable prose anchor (legacy rows, dropped
                  offsets) — and, in source view, every folded call — render as
                  separate blocks below the prose, the pre-interspersing layout. */}
              {trailingTools.length > 0 && (
                <div className="qt-chat-message-tools">
                  {trailingTools.map((toolMessage) => (
                    <ToolMessage
                      key={toolMessage.id}
                      embedded
                      message={toolMessage}
                      character={character}
                      onImageClick={onImageClick}
                      onTryUncensored={conciergeRetry?.onRetryPicture}
                    />
                  ))}
                </div>
              )}

              {/* Inline turn error: why no reply came, beside Resend. The
                  toast already announced it, so no live-region role here. */}
              {turnError && message.role === 'USER' && showResendButton && (
                <p className="qt-message-turn-error" data-testid="message-turn-error">
                  <Icon name="alert-triangle" />
                  <span>The reply went astray: {turnError}</span>
                </p>
              )}

              {/* Action bar - shows action icons at bottom of message */}
              <MessageActionBar
                disabled={!!regeneration}
                message={message}
                viewSourceMessageIds={viewSourceMessageIds}
                swipeState={swipeState}
                showResendButton={showResendButton}
                hasLLMLogs={hasLLMLogs}
                participantData={participantData}
                tokenDisplaySettings={tokenDisplaySettings}
                onToggleSystemMessageExpanded={onToggleSystemMessageExpanded}
                onCopyContent={onCopyContent}
                onSaveImage={onSaveImage}
                onToggleSourceView={onToggleSourceView}
                onEditStart={onEditStart}
                onDelete={onDelete}
                onGenerateSwipe={onGenerateSwipe}
                onTryUncensored={conciergeRetry?.onRetryTurn}
                onReattribute={onReattribute}
                onViewLLMLogs={onViewLLMLogs}
                onResend={onResend}
                onSwitchSwipe={onSwitchSwipe}
              />
            </>
          )}
        </div>
      </div>
      {/* Desktop avatar - user (right side) */}
      {message.role === 'USER' && shouldShowAvatars && messageAvatar && !onBoard && (
        <MessageDesktopAvatar messageAvatar={messageAvatar} chatId={chatId} onImageClick={onImageClick} />
      )}
    </div>
  )
}

/**
 * Memoized MessageRow component to prevent unnecessary re-renders.
 * Only re-renders when message content, edit state, or relevant UI state changes.
 */
export const MessageRow = memo(MessageRowInner, (prev, next) => {
  // Return true if props are equal (skip re-render)

  // Core message identity and content
  if (prev.message.id !== next.message.id) return false
  if (prev.message.content !== next.message.content) return false
  if (prev.message.role !== next.message.role) return false
  if (prev.messageIndex !== next.messageIndex) return false

  // Edit state
  if (prev.isEditing !== next.isEditing) return false
  if (prev.isEditing && prev.editContent !== next.editContent) return false
  if (prev.isEditing && prev.editImpact !== next.editImpact) return false
  if (prev.isEditing && prev.regenerateMemoriesOnSave !== next.regenerateMemoriesOnSave) return false

  // View source toggle (compare Set membership for this message)
  if (prev.viewSourceMessageIds.has(prev.message.id) !== next.viewSourceMessageIds.has(next.message.id)) return false

  // Swipe state
  if (prev.swipeState?.current !== next.swipeState?.current) return false
  if (prev.swipeState?.total !== next.swipeState?.total) return false

  // Display toggles
  if (prev.showResendButton !== next.showResendButton) return false
  if ((prev.turnError ?? null) !== (next.turnError ?? null)) return false
  if (prev.shouldShowAvatars !== next.shouldShowAvatars) return false

  // Streaming/generation and turn state. The row draws none of these, but the
  // re-render they force on every stream and turn tick refreshes the callbacks
  // this comparator never compares — which today masks their stale closures
  // (see the stale-closure issue). Remove them only with that fix.
  if (prev.streaming !== next.streaming) return false
  if (prev.waitingForResponse !== next.waitingForResponse) return false

  // Multi-char specific state (kept for the same reason as above)
  if (prev.isMultiChar !== next.isMultiChar) return false
  if (prev.turnState.currentTurnParticipantId !== next.turnState.currentTurnParticipantId) return false

  // Avatar info (compare by value since it's an object)
  if (prev.messageAvatar?.name !== next.messageAvatar?.name) return false
  if (prev.messageAvatar?.avatarUrl !== next.messageAvatar?.avatarUrl) return false
  if (prev.messageAvatar?.characterId !== next.messageAvatar?.characterId) return false
  if (prev.messageAvatar?.placeholder !== next.messageAvatar?.placeholder) return false
  if (prev.messageAvatar?.disguise?.wearerName !== next.messageAvatar?.disguise?.wearerName) return false

  // Rendering patterns (reference equality is fine - they're stable)
  if (prev.renderingPatterns !== next.renderingPatterns) return false
  if (prev.dialogueDetection !== next.dialogueDetection) return false

  // Force render flag (for last few messages to avoid lazy loading)
  if (prev.forceRender !== next.forceRender) return false

  // Attachments (check if array changed)
  const prevAttachments = prev.message.attachments || []
  const nextAttachments = next.message.attachments || []
  if (prevAttachments.length !== nextAttachments.length) return false

  // Pre-rendered HTML
  if (prev.message.renderedHtml !== next.message.renderedHtml) return false

  // Route trail: an O(1) identity check, normalised so undefined and null agree
  // (an untrailed row is `null` from the chat-GET projection and `?? null` from
  // the optimistic push, but a Staff bubble surfaced mid-turn may carry neither).
  // Every path that persists a trail also emits the same value on its own `done`
  // event, so a row should never render untrailed and then acquire one — this is
  // here so that if some future path ever does, the badge is not stuck on the
  // plain provider/model badge. It costs a re-render per refetch only for the
  // rare message that HAS a trail.
  //
  // Never widen this into a deep compare: the trail is immutable once saved, so
  // walking the array could only ever confirm what identity already told us.
  if ((prev.message.routeTrail ?? null) !== (next.message.routeTrail ?? null)) return false

  // Character data
  if (prev.character?.id !== next.character?.id) return false

  // Token display settings
  if (prev.tokenDisplaySettings?.showPerMessageTokens !== next.tokenDisplaySettings?.showPerMessageTokens) return false
  if (prev.tokenDisplaySettings?.showPerMessageCost !== next.tokenDisplaySettings?.showPerMessageCost) return false

  // Token data (if display is enabled)
  if (prev.tokenDisplaySettings?.showPerMessageTokens || next.tokenDisplaySettings?.showPerMessageTokens) {
    if (prev.message.promptTokens !== next.message.promptTokens) return false
    if (prev.message.completionTokens !== next.message.completionTokens) return false
  }

  // LLM logs availability
  if (prev.hasLLMLogs !== next.hasLLMLogs) return false

  // Danger flags
  const prevDangerFlags = prev.message.dangerFlags || []
  const nextDangerFlags = next.message.dangerFlags || []
  if (prevDangerFlags.length !== nextDangerFlags.length) return false
  // "Not Dangerous" flips `userOverridden` without changing the count; the
  // blur must lift when it does.
  if (prevDangerFlags.some(f => !f.userOverridden) !== nextDangerFlags.some(f => !f.userOverridden)) return false
  if (prev.conciergeDisplay?.mode !== next.conciergeDisplay?.mode) return false
  if (prev.conciergeDisplay?.showWarningBadges !== next.conciergeDisplay?.showWarningBadges) return false

  // Whisper props
  if (prev.isOverheardWhisper !== next.isOverheardWhisper) return false
  if (prev.participantNames !== next.participantNames) return false
  if (prev.announcerNames !== next.announcerNames) return false
  if (prev.currentUserId !== next.currentUserId) return false

  // Danger state
  if (prev.isDangerousChat !== next.isDangerousChat) return false
  // "Try uncensored" appears and disappears with the chat's Locked state
  if (prev.conciergeRetry !== next.conciergeRetry) return false

  // System-message collapse state
  if (prev.isSystemMessageCollapsed !== next.isSystemMessageCollapsed) return false
  if (prev.presentation !== next.presentation) return false

  // Attached (nested) tool messages — compare by length and id sequence
  const prevTools = prev.attachedToolMessages || []
  const nextTools = next.attachedToolMessages || []
  if (prevTools.length !== nextTools.length) return false
  for (let i = 0; i < prevTools.length; i++) {
    if (prevTools[i].id !== nextTools[i].id) return false
    if (prevTools[i].content !== nextTools[i].content) return false
  }

  // Thinking ("reasoning") visibility + content
  if (prev.showThinking !== next.showThinking) return false
  if (prev.thinkingCollapsedByDefault !== next.thinkingCollapsedByDefault) return false
  if (prev.message.reasoningContent !== next.message.reasoningContent) return false
  if ((prev.message.reasoningSegments?.length ?? 0) !== (next.message.reasoningSegments?.length ?? 0)) return false

  // Answer-confirmation state (badge)
  if (prev.message.confirmed !== next.message.confirmed) return false
  if (prev.message.confirmationChecked !== next.message.confirmationChecked) return false
  if (prev.message.confirmationRevised !== next.message.confirmationRevised) return false
  if (prev.message.confirmationNotes !== next.message.confirmationNotes) return false

  // Regeneration. This is the one prop that changes every animation frame, and
  // only ever on the single row being re-rolled — every other row sees null on
  // both sides and falls straight through.
  if (!prev.regeneration !== !next.regeneration) return false
  if (prev.regeneration && next.regeneration) {
    if (prev.regeneration.stage !== next.regeneration.stage) return false
    if (prev.regeneration.content !== next.regeneration.content) return false
    if (prev.regeneration.reasoning !== next.regeneration.reasoning) return false
  }

  // Props are equal, skip re-render
  return true
})
