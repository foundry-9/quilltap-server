/**
 * The LLM Logs card's name for a kind of call.
 */

import { logTypeLabel } from '@/lib/llm/log-type-label'

describe('logTypeLabel', () => {
  it('gives the short name of a known type, and an unknown type as itself', () => {
    expect(logTypeLabel('CHAT_MESSAGE')).toBe('Chat')
    expect(logTypeLabel('IMAGE_DESCRIPTION')).toBe('Image Desc')
    expect(logTypeLabel('SOMETHING_NEW')).toBe('SOMETHING_NEW')
  })
})
