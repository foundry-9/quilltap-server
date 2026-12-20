'use client'

import { memo, useState, type ReactNode } from 'react'
import { Icon } from '@/components/ui/icon'
import { Tooltip } from '@/components/ui/Tooltip'
import { useChatMentions } from '@/hooks/useChatMentions'
import type { Message } from '@/components/chat/types'
import type { NoticeEntry } from '../announcement-render-items'
import { AnnouncementBarContents, CollapsedMentionChips } from './AnnouncementChip'
import { CallBoardDialog } from './CallBoardDialog'
import {
  getAnnouncementAccentClasses,
  getAnnouncementImportance,
  getAnnouncementOutcomeState,
  getAnnouncementSenderName,
  getSystemKindDisplayLabel,
} from './system-message-labels'

/** A stack longer than {@link CALL_BOARD_STACK_CAP} + 1 shows this many and "and N more". */
export const CALL_BOARD_STACK_CAP = 4

/**
 * Which notices of a stack are shown. A stack of five or fewer shows every
 * notice; a longer one shows the first four unless it has been uncapped.
 * (Capping five would hide one notice behind a line as tall as it.)
 */
export function capStack<T>(notices: readonly T[], uncapped: boolean): { shown: readonly T[]; hidden: number } {
  if (uncapped || notices.length <= CALL_BOARD_STACK_CAP + 1) return { shown: notices, hidden: 0 }
  return { shown: notices.slice(0, CALL_BOARD_STACK_CAP), hidden: notices.length - CALL_BOARD_STACK_CAP }
}

/**
 * The highest importance in a stack, for a folded pip's tint. A Pascal roll
 * outcome counts as high.
 */
export function stackImportance(messages: readonly Message[]): 'high' | 'medium' | 'low' {
  let best: 'high' | 'medium' | 'low' = 'low'
  for (const message of messages) {
    const level = getAnnouncementOutcomeState(message) ? 'high' : getAnnouncementImportance(message)
    if (level === 'high') return 'high'
    if (level === 'medium') best = 'medium'
  }
  return best
}

/** The pip's tint for each importance, written out so the theme-hook lint can see each class. */
const PIP_IMPORTANCE_CLASS: Record<'high' | 'medium' | 'low', string> = {
  high: 'qt-call-board-pip-high',
  medium: 'qt-call-board-pip-medium',
  low: 'qt-call-board-pip-low',
}

/** The Librarian's kinds that report a change to a document or folder. */
const LIBRARIAN_CHANGE_KIND = /^(saved|deleted|folder-(created|deleted)|(created|edited|moved|copied|blob-written)-by-(user|character))$/
/** A fenced diff in an announcement's text. */
const DIFF_FENCE = /^```diff\s*$/m

/**
 * Whether an entry offers "Open larger": a wide dialog with the same body.
 * The Librarian's reports of a document change (the `doc_*` tools and the
 * editor's saves) and any announcement that shows a diff do; an Ariel
 * terminal opens its own dialog instead.
 */
export function offersWideView(message: Pick<Message, 'systemSender' | 'systemKind' | 'content'>): boolean {
  if (message.systemSender === 'ariel') return false
  if (message.systemSender === 'librarian' && message.systemKind && LIBRARIAN_CHANGE_KIND.test(message.systemKind)) {
    return true
  }
  return DIFF_FENCE.test(message.content ?? '')
}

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
