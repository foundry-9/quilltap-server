'use client'

import { memo, useState, type ReactNode } from 'react'
import { Icon } from '@/components/ui/icon'
import { Tooltip } from '@/components/ui/Tooltip'
import { useChatMentions } from '@/hooks/useChatMentions'
import type { NoticeEntry } from '../announcement-render-items'
import { AnnouncementBarContents, CollapsedMentionChips } from './AnnouncementChip'
import { CallBoardDialog } from './CallBoardDialog'
import {
  getAnnouncementAccentClasses,
  getAnnouncementSenderName,
  getSystemKindDisplayLabel,
} from './system-message-labels'
import {
  CALL_BOARD_STACK_CAP,
  PIP_IMPORTANCE_CLASS,
  capStack,
  offersWideView,
  stackImportance,
} from '@/lib/ui/salon/call-board'

export { CALL_BOARD_STACK_CAP, capStack, offersWideView, stackImportance }

/** Draws a notice's body: the expanded announcement, in its board presentation. */
export type NoticeBodyRenderer = (notice: NoticeEntry) => ReactNode

interface NameProps {
  /** Participant id → display name, for naming a whisper's audience. */
  participantNames?: Record<string, string>
  /** Character id → name, for naming a `customAnnouncer`. */
  announcerNames?: Record<string, string>
  /** The operator's user id, so a private run's whisper reads "to you". */
  currentUserId?: string | null
}

/** The Call Board's sticky header: its title and the fold button, or only the button when folded. */
export function CallBoardHeader({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? 'Show the Call Board' : 'Fold the Call Board away'
  return (
    <div className="qt-call-board-header">
      {!collapsed && <h2 className="qt-call-board-title">The Call Board</h2>}
      <Tooltip content={label}>
        <button type="button" className="qt-call-board-toggle" onClick={onToggle} aria-label={label}>
          <Icon name={collapsed ? 'chevron-left' : 'chevron-right'} className="w-4 h-4" aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  )
}

/** One notice on the Call Board: a one-line header that opens its body in place. */
const CallBoardEntry = memo(function CallBoardEntry({
  notice,
  open,
  chatId,
  onToggle,
  renderBody,
  participantNames,
  announcerNames,
  currentUserId,
}: NameProps & {
  notice: NoticeEntry
  open: boolean
  chatId?: string
  onToggle: (noticeId: string, header: HTMLElement) => void
  renderBody: NoticeBodyRenderer
}) {
  const { message } = notice
  const accent = getAnnouncementAccentClasses(message)
  const isWhisper = !!message.targetParticipantIds?.length
  const people = useChatMentions('absent', chatId, message.id)
  const things = useChatMentions('atlas', chatId, message.id)
  const [wide, setWide] = useState(false)
  const bodyId = `call-board-body-${message.id}`
  const entryClass = ['qt-call-board-entry', open ? 'qt-call-board-entry-open' : '', isWhisper ? 'qt-call-board-entry-whisper' : '']
    .filter(Boolean)
    .join(' ')
  const wideTitle = `${getAnnouncementSenderName(message, announcerNames)} — ${getSystemKindDisplayLabel(message) || 'announcement'}`

  return (
    <div className={entryClass}>
      <button
        type="button"
        id={`message-${message.id}`}
        data-message-id={message.id}
        data-staff={message.systemSender ?? undefined}
        className={`qt-call-board-entry-header${accent ? ` ${accent}` : ''}`}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={(event) => onToggle(message.id, event.currentTarget)}
      >
        <AnnouncementBarContents
          message={message}
          expanded={open}
          participantNames={participantNames}
          announcerNames={announcerNames}
          currentUserId={currentUserId}
        />
      </button>
      {!open && (people.length > 0 || things.length > 0) && (
        <div className="qt-call-board-entry-mentions">
          <CollapsedMentionChips people={people} things={things} />
        </div>
      )}
      {open && (
        <div id={bodyId} role="region" aria-labelledby={`message-${message.id}`} className="qt-call-board-entry-body">
          {offersWideView(message) && (
            <button
              type="button"
              className="qt-call-board-entry-wide"
              onClick={() => setWide(true)}
            >
              <Icon name="expand" className="w-3 h-3" aria-hidden="true" />
              Open larger
            </button>
          )}
          {renderBody(notice)}
          <CallBoardDialog isOpen={wide} onClose={() => setWide(false)} title={wideTitle}>
            {wide && <div className="qt-call-board-dialog-message">{renderBody(notice)}</div>}
          </CallBoardDialog>
        </div>
      )}
    </div>
  )
})

/** Everything the board cell needs from the Call Board's state. */
export interface CallBoardCellState {
  collapsed: boolean
  openNoticeId: string | null
  uncapped: ReadonlySet<string>
  toggleNotice: (noticeId: string, header: HTMLElement) => void
  toggleUncapped: (anchorId: string, control: HTMLElement) => void
  showBoardAt: (control: HTMLElement) => void
}

/**
 * The Call Board's cell of one virtual row: the stack of notices that came
 * before the row's message (or the latest ones, in the tail row), a folded
 * pip, or nothing. Drawn before the row's chat cell in the DOM, so reading
 * order is the announcements, then the message they precede.
 */
export function CallBoardCell({
  anchorId,
  anchorName,
  notices,
  board,
  chatId,
  renderBody,
  participantNames,
  announcerNames,
  currentUserId,
}: NameProps & {
  /** The render-item id the stack belongs to. */
  anchorId: string
  /** Whose message the stack precedes; null for the tail. */
  anchorName: string | null
  notices: NoticeEntry[]
  board: CallBoardCellState
  chatId?: string
  renderBody: NoticeBodyRenderer
}) {
  if (notices.length === 0) return <div className="qt-call-board-cell" />

  const before = anchorName ? `before ${anchorName}’s message` : 'at the end of the chat'
  if (board.collapsed) {
    const count = notices.length
    const importance = stackImportance(notices.map(n => n.message))
    return (
      <div className="qt-call-board-cell">
        <button
          type="button"
          className={`qt-call-board-pip ${PIP_IMPORTANCE_CLASS[importance]}`}
          aria-label={`${count} ${count === 1 ? 'announcement' : 'announcements'} ${before}. Show the Call Board.`}
          onClick={(event) => board.showBoardAt(event.currentTarget)}
        >
          {count}
        </button>
      </div>
    )
  }

  const uncapped = board.uncapped.has(anchorId)
  const { shown, hidden } = capStack(notices, uncapped)
  const longStack = notices.length > CALL_BOARD_STACK_CAP + 1
  return (
    <div className="qt-call-board-cell">
      <div
        className="qt-call-board-stack"
        role="group"
        aria-label={anchorName ? `Announcements before ${anchorName}’s message` : 'Latest announcements'}
      >
        {shown.map(notice => (
          <CallBoardEntry
            key={notice.message.id}
            notice={notice}
            open={board.openNoticeId === notice.message.id}
            chatId={chatId}
            onToggle={board.toggleNotice}
            renderBody={renderBody}
            participantNames={participantNames}
            announcerNames={announcerNames}
            currentUserId={currentUserId}
          />
        ))}
        {longStack && (
          <button
            type="button"
            className="qt-call-board-more"
            aria-expanded={uncapped}
            onClick={(event) => board.toggleUncapped(anchorId, event.currentTarget)}
          >
            {uncapped ? 'Show fewer' : `and ${hidden} more`}
          </button>
        )}
      </div>
    </div>
  )
}
