/**
 * `submit_final_response`'s `response` argument is model-written JSON and is
 * not always a string. The tool loop used to take `(response as string) ||
 * prose`, so an object, array or number became the turn's response and threw
 * at the next `text.trim()` (`extractSubmitFinalResponseFromText`).
 */

import { submitFinalResponseText, submittedAnswer } from '@/lib/services/agent-loop/submit-final-response'
import { extractSubmitFinalResponseFromText } from '@/lib/services/chat-message/agent-mode-resolver.service'

jest.mock('@/lib/services/chat-message/streaming.service', () => ({ streamMessage: jest.fn() }))

describe('submitFinalResponseText', () => {
  it('takes a non-empty string as is', () => {
    expect(submitFinalResponseText('The answer is 42.', 'prose')).toBe('The answer is 42.')
  })

  it('falls back to the prose for an empty or missing response', () => {
    expect(submitFinalResponseText('', 'prose')).toBe('prose')
    expect(submitFinalResponseText(undefined, 'prose')).toBe('prose')
    expect(submitFinalResponseText(null, 'prose')).toBe('prose')
  })

  it('writes an object or array out as JSON', () => {
    expect(JSON.parse(submitFinalResponseText({ summary: 'done', items: [1, 2] }, 'prose'))).toEqual({
      summary: 'done',
      items: [1, 2],
    })
    expect(JSON.parse(submitFinalResponseText(['a', 'b'], 'prose'))).toEqual(['a', 'b'])
  })

  it('falls back to the prose for a number or boolean', () => {
    expect(submitFinalResponseText(42, 'prose')).toBe('prose')
    expect(submitFinalResponseText(true, 'prose')).toBe('prose')
  })

  it('always hands the text helpers a string', () => {
    for (const value of [{ a: 1 }, [1], 7, false, null, undefined, 'x']) {
      expect(() => extractSubmitFinalResponseFromText(submitFinalResponseText(value, 'prose'))).not.toThrow()
    }
  })
})

describe('submittedAnswer', () => {
  const PROSE = 'The mill stands where\n\nthe two rivers meet.'
  const cut = (response: string) => ({ arguments: { response }, answerCutShort: true as const })

  it.each([
    ['a whole submission, however short, replaces the prose', { arguments: { response: 'Nine.' } }, 'Nine.'],
    ['a part longer than the prose replaces it', cut('By the mill, where the two rivers meet, there is'), 'By the mill, where the two rivers meet, there is'],
    ['a shorter part is kept after the prose', cut('In sho'), `${PROSE}\n\nIn sho`],
    ['a part the prose already holds adds nothing', cut('The mill stands where the t'), PROSE],
    ['a call with no answer leaves the prose', { arguments: {} }, PROSE],
    ['no call leaves the prose', undefined, PROSE],
  ])('%s', (_label, call, answer) => {
    expect(submittedAnswer(call, PROSE)).toBe(answer)
  })

  it('takes a part that came with no prose', () => {
    expect(submittedAnswer(cut('In sho'), '')).toBe('In sho')
  })
})
