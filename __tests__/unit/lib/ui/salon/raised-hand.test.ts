/** The chip beside the composer while a hand is up: who has it, and whether pressing the chip lowers it. */

import { describeRaisedHand } from '@/lib/ui/salon/raised-hand'

it('can be lowered only while nobody has been asked', () => {
  expect(describeRaisedHand({ kind: 'raised' }).lowers).toBe(true)
  for (const kind of ['asked', 'yielded', 'declined'] as const) expect(describeRaisedHand({ kind, characterName: 'Ada' }).lowers).toBe(false)
  expect(describeRaisedHand({ kind: 'unasked' }).lowers).toBe(false)
})

it('names who was asked and what they answered', () => {
  expect(describeRaisedHand({ kind: 'asked', characterName: 'Ada' }).label).toMatch(/^Ada is weighing/)
  expect(describeRaisedHand({ kind: 'yielded', characterName: 'Ada' }).label).toMatch(/^Ada yields the floor/)
  expect(describeRaisedHand({ kind: 'declined', characterName: 'Ada' }).label).toMatch(/^Ada carried on regardless/)
  expect(describeRaisedHand({ kind: 'raised' }).label).toMatch(/^Hand raised/)
  expect(describeRaisedHand({ kind: 'unasked' }).label).toMatch(/before anyone was asked/)
})
