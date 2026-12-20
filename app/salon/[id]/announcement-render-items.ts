import type { Message } from '@/components/chat/types'
import type { GreenRoomState } from './hooks/useGreenRoom'
import { isEstablishedFactAnnouncement } from '@/lib/chat/established-fact'

/**
 * A single entry in the virtualized Salon message list. Either an ordinary
 * message row (regular turn, expanded announcement, standalone TOOL row) or a
 * group of consecutive *collapsed* announcements that the UI packs into one
 * flex-wrapping row of chips, or a docked Green Room card (a UI-only record
 * of an opening or a watched join, placed where its part of the conversation
 * began).
 *
 * `messageIndex` is the index into the flat `renderMessages` array (the
 * post-tool-grouping list). It is preserved through this transform because the
 * TOOL-row backward participant-walk and the near-end `forceRender` heuristic
 * in VirtualizedMessageList both reason about that flat index, not the
 * render-item index.
 */
export type RenderItem =
  | {
      kind: 'message'
      id: string
      message: Message
      messageIndex: number
      /**
       * Board mode only: the notices (Staff announcements the Call Board
       * shows) that came just before this message, in chat order. They are
       * drawn beside it, in the Call Board column, never as rows of their own.
       */
      notices?: NoticeEntry[]
    }
  | {
      kind: 'announcement-group'
      id: string
      members: { message: Message; messageIndex: number }[]
    }
  /**
   * Board mode only: notices at the end of the chat that no message follows
   * yet. Its row has an empty chat cell; when the next message lands, the
   * notices move to that message's item.
   */
  | { kind: 'notice-tail'; id: typeof NOTICE_TAIL_ID; notices: NoticeEntry[] }
  | { kind: 'green-room'; id: string; room: GreenRoomState }

/** One notice on the Call Board, with its index in the flat message list. */
export interface NoticeEntry {
  message: Message
  messageIndex: number
}

/** The id of the one `notice-tail` render-item. */
export const NOTICE_TAIL_ID = 'notice-tail'

/**
 * The message ids a render-item stands for (none for a Green Room card), in
 * chat order: a message item's notices come before its own message.
 *
 * `ownOnly` narrows a message item to its own message, leaving out the notices
 * drawn beside it (a `notice-tail`'s notices are its own). Green Room placement
 * and the scene-close dividers ask that narrower question; reveal and
 * delete-next-focus need every id.
 */
export function renderItemMessageIds(item: RenderItem, options: { ownOnly?: boolean } = {}): string[] {
  if (item.kind === 'message') {
    if (options.ownOnly || !item.notices?.length) return [item.message.id]
    return [...item.notices.map(n => n.message.id), item.message.id]
  }
  if (item.kind === 'announcement-group') return item.members.map(m => m.message.id)
  if (item.kind === 'notice-tail') return item.notices.map(n => n.message.id)
  return []
}

/** The notices a render-item carries on the Call Board (none outside board mode). */
export function renderItemNotices(item: RenderItem): NoticeEntry[] {
  if (item.kind === 'message') return item.notices ?? []
  if (item.kind === 'notice-tail') return item.notices
  return []
}

/**
 * Whether a Staff-authored announcement always renders as a full, expanded row
 * and never as a collapsed chip, whatever the expand/collapse state. This is
 * the one rule for "never collapsed": `buildRenderItems` uses it (through
 * `isCollapsedAnnouncement`) to keep these out of chip groups, and the message
 * list uses it for the `isSystemMessageCollapsed` it hands `MessageRow`.
 *
 * Carina (inline LLM queries) reference answers are exempt: although they carry
 * `systemSender: 'carina'`, they are real reference answers that must always
 * render as a full row (with the answerer character's own avatar and the answer
 * text), not as a collapsed chip.
 *
 * Suparṇā mail-delivery whispers are likewise exempt: a letter the operator can
 * see is one addressed to their own character (the visibility filter only shows
 * a targeted whisper when it targets a user-controlled participant), and those
 * are significant enough to read in full rather than pack into a chip.
 *
 * Pascal's roll outcomes are exempt on the same grounds: a `custom-tool-result`
 * is the table's binding verdict on the scene — the roll, the value, and the
 * outcome it landed on — and it must be legible in full rather than reduced to
 * a chip the reader has to unpack.
 *
 * A machine-delivered established fact (Deus Ex Machina) is exempt too: it is
 * what is now true in the story, so it renders as a full band, expanded, and
 * never collapses into a run of Host chips.
 */
export function isAlwaysExpandedAnnouncement(message: Message): boolean {
  if (message.systemSender === 'carina') return true
  if (isEstablishedFactAnnouncement(message)) return true
  if (message.systemSender === 'suparna' && message.systemKind === 'mail-delivery') return true
  if (message.systemSender === 'pascal' && message.systemKind === 'custom-tool-result') return true
  return false
}

/**
 * Whether a message is a *collapsed* Staff-authored announcement — i.e. one
 * that should render as a packed chip rather than a full message row. A
 * systemSender message the user has explicitly expanded is NOT collapsed and
 * therefore breaks out of any surrounding chip group, and neither is one that
 * `isAlwaysExpandedAnnouncement` exempts.
 */
export function isCollapsedAnnouncement(message: Message, expandedSystemMessageIds: Set<string>): boolean {
  if (isAlwaysExpandedAnnouncement(message)) return false
  return !!message.systemSender && !expandedSystemMessageIds.has(message.id)
}

/**
 * Whether a message is a *notice*: a Staff announcement that the Call Board
 * shows in its column when the chat is wide enough. It is exactly what is a
 * chip in a narrow chat — every Staff announcement except the ones
 * `isAlwaysExpandedAnnouncement` keeps in full in the chat column. Unlike
 * `isCollapsedAnnouncement`, it takes no expanded set: on the Call Board an
 * open notice is still a notice.
 */
export function isNotice(message: Message): boolean {
  return !!message.systemSender && !isAlwaysExpandedAnnouncement(message)
}

/**
 * Render-items for board mode, when the Call Board is beside the chat.
 *
 * Every notice is attached to the next item that is not one (its *anchor*: a
 * user or character message, a standalone TOOL row, an always-expanded Staff
 * row), so the two share one virtual row and stay level whatever is measured.
 * Notices that nothing follows yet become the one `notice-tail` item. A
 * notice's `messageIndex` is still its index in the flat list.
 *
 * Pure transform: no React, no side effects.
 */
export function buildBoardRenderItems(messages: Message[]): RenderItem[] {
  const items: RenderItem[] = []
  let pending: NoticeEntry[] = []
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    if (isNotice(message)) {
      pending.push({ message, messageIndex: i })
      continue
    }
    items.push(
      pending.length > 0
        ? { kind: 'message', id: message.id, message, messageIndex: i, notices: pending }
        : { kind: 'message', id: message.id, message, messageIndex: i },
    )
    pending = []
  }
  if (pending.length > 0) items.push({ kind: 'notice-tail', id: NOTICE_TAIL_ID, notices: pending })
  return items
}

/**
 * Layer render-items on top of the flat (post-tool-grouping) message list.
 *
 * Consecutive collapsed announcements coalesce into a single
 * `announcement-group`; every other row — including an *expanded* announcement —
 * flushes the current group and is emitted as its own `message` item. Expanding
 * one announcement inside a run therefore splits it naturally into
 * chips-before / expanded-message / chips-after.
 *
 * A lone collapsed announcement still becomes a one-member group so the chip
 * styling lives in exactly one place. Group ids are prefixed with `group:` so
 * they never collide with a raw message id used as a `message` item's id.
 *
 * Pure transform: no React, no side effects.
 */
export function buildRenderItems(
  messages: Message[],
  expandedSystemMessageIds: Set<string>,
): RenderItem[] {
  const items: RenderItem[] = []
  let group: { message: Message; messageIndex: number }[] | null = null

  const flushGroup = () => {
    if (group && group.length > 0) {
      items.push({
        kind: 'announcement-group',
        id: `group:${group[0].message.id}`,
        members: group,
      })
    }
    group = null
  }

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    if (isCollapsedAnnouncement(message, expandedSystemMessageIds)) {
      if (!group) group = []
      group.push({ message, messageIndex: i })
      continue
    }
    flushGroup()
    items.push({ kind: 'message', id: message.id, message, messageIndex: i })
  }
  flushGroup()

  return items
}

/**
 * Place docked Green Room cards into the render-items, each at the head of its
 * own part of the conversation: just after the last item whose *own* message
 * was already on the page when that room began (the very top when none does).
 * Notices drawn beside a later message do not count, or a card would dock
 * after a message that arrived after the room. Rooms keep their session order,
 * so two docked at one point stay in order.
 *
 * Pure transform: no React, no side effects.
 */
export function insertGreenRoomItems(items: RenderItem[], rooms: GreenRoomState[]): RenderItem[] {
  if (rooms.length === 0) return items
  const placements = rooms.map((room, order) => {
    const prior = new Set(room.priorMessageIds)
    let at = 0
    for (let i = items.length - 1; i >= 0; i--) {
      if (renderItemMessageIds(items[i], { ownOnly: true }).some(id => prior.has(id))) {
        at = i + 1
        break
      }
    }
    return { at, order, item: { kind: 'green-room', id: `green-room:${room.id}`, room } as RenderItem }
  })
  const out: RenderItem[] = []
  let p = 0
  placements.sort((a, b) => a.at - b.at || a.order - b.order)
  for (let i = 0; i <= items.length; i++) {
    while (p < placements.length && placements[p].at === i) out.push(placements[p++].item)
    if (i < items.length) out.push(items[i])
  }
  return out
}
