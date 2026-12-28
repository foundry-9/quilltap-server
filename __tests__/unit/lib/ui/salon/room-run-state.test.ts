/**
 * `describeRunStateMessage` (`lib/ui/salon/room-run-state`).
 */

import { describeRunStateMessage } from '@/lib/ui/salon/room-run-state'

describe('describeRunStateMessage', () => {
  it.each([
    [null, null],
    ['budget:turns', 'The run has spoken its allotted number of turns.'],
    ['budget:tokens_user_daily', 'Your daily token budget is spent; the room waits for tomorrow.'],
    ['budget:usage_unreadable', 'The room’s expenditure could not be counted, so it waits. See that LLM logging is switched on, or remove the limits on tokens and spending, then resume it.'],
    ['manual:stopped', 'Stopped by your hand.'],
    ['restart:interrupted', 'Quilltap was shut down mid-run; the room was paused where it stood.'],
    ['no_eligible_speaker:all_absent', 'Nobody was fit to take the next turn (all_absent).'],
    ['no_eligible_speaker:user_turn', 'Nobody was fit to take the next turn: no character of the AI’s is present in the room.'],
    ['turn_failed:boom', 'A turn went awry: boom'],
    ['turn_error:The provider returned an empty reply.', 'A turn went awry: The provider returned an empty reply.'],
    ['turn_error:Invalid API key: check it', 'A turn went awry: Invalid API key: check it'],
    ['start:enqueue_failed', 'The run could not be set going. Pray try again.'],
    ['schedule:enqueue_failed', 'The scheduled run could not be set going; the room waits for its next appointed hour.'],
    ['something:new', 'something:new'],
    ['budget:unheard_of', 'budget:unheard_of'],
  ])('puts %p in words', (code, words) => {
    expect(describeRunStateMessage(code)).toBe(words)
  })
})
