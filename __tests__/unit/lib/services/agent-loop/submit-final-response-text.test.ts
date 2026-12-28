/**
 * `submit_final_response`'s `response` argument is model-written JSON and is
 * not always a string. The tool loop used to take `(response as string) ||
 * prose`, so an object, array or number became the turn's response and threw
 * at the next `text.trim()` (`extractSubmitFinalResponseFromText`).
 */

import { submitFinalResponseText } from '@/lib/services/agent-loop/submit-final-response'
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
