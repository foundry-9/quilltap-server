/**
 * `SUBMISSION_RESTORED_NOTE`, `sendFailureToastText`, `failedTurnToastText`
 * (`lib/ui/salon/stream-helpers`).
 */

import { SUBMISSION_RESTORED_NOTE, failedTurnToastText, sendFailureToastText } from '@/lib/ui/salon/stream-helpers'

describe('sendFailureToastText', () => {
  it('ends the reason as a sentence before the restored note', () => {
    expect(sendFailureToastText('Failed to generate response: No API key configured', true))
      .toBe(`Failed to generate response: No API key configured. ${SUBMISSION_RESTORED_NOTE}`)
    expect(sendFailureToastText('Please try again.', true)).toBe(`Please try again. ${SUBMISSION_RESTORED_NOTE}`)
    expect(sendFailureToastText('Nothing restored', false)).toBe('Nothing restored')
  })
})

describe('failedTurnToastText', () => {
  const closing = 'Press Resume in the sidebar to carry on.'

  it('names the character and gives the reason as a sentence', () => {
    expect(failedTurnToastText({ characterName: 'Percival', reason: '400 Usage limit\n reached' }))
      .toBe(`Percival's turn failed, so auto-responses are paused. The reason given: 400 Usage limit reached. ${closing}`)
  })

  it('says what it can when the name or the reason is missing', () => {
    expect(failedTurnToastText()).toBe(`A character's turn failed, so auto-responses are paused. ${closing}`)
    expect(failedTurnToastText({ characterName: null, reason: 'Gone.' })).toContain('A character\'s turn failed')
    expect(failedTurnToastText({ characterName: 'Inez', reason: '  ' })).toBe(`Inez's turn failed, so auto-responses are paused. ${closing}`)
  })

  it('cuts a very long reason short', () => {
    const text = failedTurnToastText({ characterName: 'Inez', reason: 'x'.repeat(5000) })
    expect(text).toContain('x… Press Resume')
    expect(text.length).toBeLessThan(450)
  })
})
