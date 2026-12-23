/**
 * The Call Board's rules, shared by both UIs (5.0 port): when there is room
 * for it, which notices of a stack are shown, how a folded stack is tinted,
 * which entries open larger, and how a row is held where it is on screen while
 * what is above it changes. Browser code; nothing here is a component.
 *
 * @module lib/ui/salon/call-board
 */

import { CALL_BOARD_MIN_WIDTH } from '@/lib/layout/breakpoints'
import type { Message } from './types'
import { getAnnouncementImportance, getAnnouncementOutcomeState } from './system-message-labels'

/**
 * The answer to "is there room for the Call Board?" for a measured width.
 *
 * A width of 0 (or less) is ignored and the previous answer kept: a
 * kept-alive workspace tab that is hidden measures 0, and must not fall back
 * to inline mode and lose its place.
 */
export function callBoardRoomFor(width: number, previous: boolean, minWidth = CALL_BOARD_MIN_WIDTH): boolean {
  if (!(width > 0)) return previous
  return width >= minWidth
}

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
export const PIP_IMPORTANCE_CLASS: Record<'high' | 'medium' | 'low', string> = {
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

/** Where the folded / displayed choice is kept: one setting for every chat. */
export const CALL_BOARD_COLLAPSED_KEY = 'quilltap.salon-call-board.collapsed'

/** How many frames the scroll correction keeps checking after a change. */
const KEEP_IN_PLACE_FRAMES = 6

/**
 * The switch between inline and board mode comes with a resize that reflows
 * every mounted row, and the virtualizer re-measures them over many frames:
 * hold the row under the eye for longer (about half a second).
 */
export const MODE_SWITCH_FRAMES = 30

/**
 * Hold an element where it is on screen across a change that moves what is
 * above it (an entry opening or closing, the Call Board folding, the switch
 * between board and inline mode). Records the element's top, makes the change,
 * then — once React has committed and the virtualizer has re-measured the rows
 * — adds the drift to the scroller's `scrollTop`. It keeps checking for a few
 * frames, because rows are measured on a microtask and through a
 * `ResizeObserver`, not in the same frame.
 *
 * `find` is asked again on every frame, so the element may be replaced (a row
 * re-keyed by a mode switch) as long as `find` can name its successor.
 *
 * This never scrolls to the bottom and never counts as new content: the
 * auto-scroll hook sees only an ordinary scroll, so a reader still at the
 * bottom goes on following a stream and one who is not stops, as for a
 * manual scroll.
 */
export function keepInPlace(
  scroller: HTMLElement | null,
  find: () => HTMLElement | null,
  change: () => void,
  frames: number = KEEP_IN_PLACE_FRAMES,
): void {
  const before = scroller ? find() : null
  if (!scroller || !before) {
    change()
    return
  }
  const top = before.getBoundingClientRect().top
  change()
  if (typeof requestAnimationFrame === 'undefined') return
  let frame = 0
  const settle = () => {
    const element = find()
    if (element?.isConnected) {
      const drift = element.getBoundingClientRect().top - top
      if (Math.abs(drift) > 0.5) scroller.scrollTop += drift
    }
    if (++frame < frames) requestAnimationFrame(settle)
  }
  requestAnimationFrame(settle)
}

/** A message row in the chat column (not a notice on the Call Board, not a chip). */
function isChatColumnRow(element: Element): boolean {
  return !element.closest('.qt-call-board-cell, .qt-chat-announcement-group')
}

/**
 * The id of the first message row in the chat column whose bottom is below
 * the scroller's top edge: what the reader's eye is on.
 */
export function firstVisibleMessageId(scroller: HTMLElement): string | null {
  const top = scroller.getBoundingClientRect().top
  for (const element of scroller.querySelectorAll<HTMLElement>('[data-message-id]')) {
    if (!isChatColumnRow(element)) continue
    if (element.getBoundingClientRect().bottom > top) return element.dataset.messageId ?? null
  }
  return null
}

/** Find the chat-column row for a message id. */
export function findMessageRow(scroller: HTMLElement, messageId: string): HTMLElement | null {
  for (const element of scroller.querySelectorAll<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)) {
    if (isChatColumnRow(element)) return element
  }
  return null
}

/** Hold the first visible message row in place across `change`. */
export function keepFirstVisibleRowInPlace(scroller: HTMLElement | null, change: () => void): void {
  const messageId = scroller ? firstVisibleMessageId(scroller) : null
  if (!scroller || !messageId) {
    change()
    return
  }
  keepInPlace(scroller, () => findMessageRow(scroller, messageId), change)
}

/** The virtual row an element is drawn in (it keeps its node while its item keeps its key). */
export function virtualRowOf(element: HTMLElement): HTMLElement {
  return element.closest<HTMLElement>('[data-index]') ?? element
}
