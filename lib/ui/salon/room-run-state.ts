/**
 * An autonomous room's run state in words, for the notice in the composer's
 * place (#670) and the Scheduled Autonomous Rooms card.
 *
 * Client-only and pure.
 *
 * @module lib/ui/salon/room-run-state
 */

import type { AutonomousRoomRow } from '@/lib/api/contract/responses/system'

/** The badge's word for each run state. */
export const STATE_LABEL: Record<NonNullable<AutonomousRoomRow['runState']>, string> = {
  idle: 'Idle',
  running: 'Running',
  paused: 'Paused',
  stopped: 'Stopped',
  budgetExhausted: 'Out of budget',
  error: 'Error',
}

const BUDGET_REASON: Record<string, string> = {
  turns: 'The run has spoken its allotted number of turns.',
  wall_clock: 'The run has had its allotted time.',
  tokens_room: 'The run has spent its allotted tokens.',
  spend: 'The run has reached its spending cap.',
  tokens_user_daily: 'Your daily token budget is spent; the room waits for tomorrow.',
  usage_unreadable:
    'The room’s limits, or what it has spent against them, could not be read, so it waits. If its tokens or its spending are limited, see that LLM logging is switched on, or remove those limits. Then resume it. Should it pause so again, restart Quilltap.',
}

/**
 * The room's `runStateMessage` is a code (`budget:turns`, `manual:paused`,
 * `turn_error:<the failure's own words>`…, written by the runner and the room service); this
 * puts it in words. An unknown code is shown as it is.
 */
export function describeRunStateMessage(message: string | null | undefined): string | null {
  if (!message) return null
  const sep = message.indexOf(':')
  const kind = sep === -1 ? message : message.slice(0, sep)
  const detail = sep === -1 ? '' : message.slice(sep + 1)
  switch (kind) {
    case 'budget':
      return BUDGET_REASON[detail] ?? message
    case 'manual':
      if (detail === 'paused') return 'Paused by your hand.'
      if (detail === 'stopped') return 'Stopped by your hand.'
      return message
    case 'arrival':
      if (detail === 'stopped') {
        return 'The room arrived with its clock stopped; it will neither stir nor spend a farthing until you start it.'
      }
      return message
    case 'restart':
      return 'Quilltap was shut down mid-run; the room was paused where it stood.'
    case 'start':
      return detail === 'enqueue_failed' ? 'The run could not be set going. Pray try again.' : message
    case 'schedule':
      return detail === 'enqueue_failed'
        ? 'The scheduled run could not be set going; the room waits for its next appointed hour.'
        : message
    case 'no_eligible_speaker':
      if (detail === 'user_turn') return 'Nobody was fit to take the next turn: no character of the AI’s is present in the room.'
      return detail ? `Nobody was fit to take the next turn (${detail}).` : 'Nobody was fit to take the next turn.'
    case 'turn_error':
    case 'turn_failed':
      return detail ? `A turn went awry: ${detail}` : 'A turn went awry.'
    default:
      return message
  }
}
