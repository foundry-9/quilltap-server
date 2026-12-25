/**
 * The Call Board's rules: when there is room for it, which notices of a stack
 * are shown, how a folded stack is tinted, which entries open larger, and which
 * virtual row an element is drawn in. Browser code; nothing here is a component.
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

/** The virtual row an element is drawn in (it keeps its node while its item keeps its key). */
export function virtualRowOf(element: HTMLElement): HTMLElement {
  return element.closest<HTMLElement>('[data-index]') ?? element
}
