/**
 * `describeRunStateMessage` (`lib/ui/salon/room-run-state`).
 */

import { describeRunStateMessage } from '@/lib/ui/salon/room-run-state'

describe('describeRunStateMessage', () => {
  it.each([
    [null, null],
    ['budget:turns', 'The run has spoken its allotted number of turns.'],
    ['budget:tokens_user_daily', 'Your daily token budget is spent; the room waits for tomorrow.'],
    ['manual:stopped', 'Stopped by your hand.'],
    ['restart:interrupted', 'Quilltap was shut down mid-run; the room was paused where it stood.'],
    ['no_eligible_speaker:all_absent', 'Nobody was fit to take the next turn (all_absent).'],
    ['turn_failed:boom', 'A turn went awry: boom'],
    ['something:new', 'something:new'],
    ['budget:unheard_of', 'budget:unheard_of'],
  ])('puts %p in words', (code, words) => {
    expect(describeRunStateMessage(code)).toBe(words)
  })
})
