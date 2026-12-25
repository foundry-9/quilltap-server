/**
 * `SUBMISSION_RESTORED_NOTE`, `sendFailureToastText`
 * (`lib/ui/salon/stream-helpers`).
 */

import { SUBMISSION_RESTORED_NOTE, sendFailureToastText } from '@/lib/ui/salon/stream-helpers'

describe('sendFailureToastText', () => {
  it('ends the reason as a sentence before the restored note', () => {
    expect(sendFailureToastText('Failed to generate response: No API key configured', true))
      .toBe(`Failed to generate response: No API key configured. ${SUBMISSION_RESTORED_NOTE}`)
    expect(sendFailureToastText('Please try again.', true)).toBe(`Please try again. ${SUBMISSION_RESTORED_NOTE}`)
    expect(sendFailureToastText('Nothing restored', false)).toBe('Nothing restored')
  })
})
