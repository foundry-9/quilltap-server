import { describe, it, expect } from '@jest/globals'
import { yieldRecallToNewestLine } from '@/lib/chat/context/recall-yield'
import { buildCommonplaceLLMContext } from '@/lib/services/commonplace-notifications/writer'

// The room history has is a fixed budget less the recall text's length: a
// stand-in for the caller's measure that makes every drop visible.
const BUDGET = 3000
const remainingFor = (text: string) => BUDGET - text.length

const parts = {
  currentState: 'The tavern is quiet.',
  recap: 'R'.repeat(100),
  relevant: 'M'.repeat(200),
  interChar: 'I'.repeat(200),
  lore: 'The river runs north.',
  relevantConversations: 'C'.repeat(300),
}

describe('yieldRecallToNewestLine (#773)', () => {
  it('drops nothing when the newest line already fits', () => {
    const result = yieldRecallToNewestLine({ parts, newestLineTokens: 50, remainingFor })
    expect(result.dropped).toEqual([])
    expect(result.text).toContain('C'.repeat(300))
  })

  it('drops the loosest recall first and stops as soon as the line fits', () => {
    // One token more than the room left once past conversations go: the
    // inter-character recall has to go too, and nothing after it.
    const afterConversations = remainingFor(buildCommonplaceLLMContext({ ...parts, relevantConversations: undefined }))
    const result = yieldRecallToNewestLine({ parts, newestLineTokens: afterConversations + 1, remainingFor })
    expect(result.dropped).toEqual(['relevantConversations', 'interChar'])
    expect(result.text).toContain('M'.repeat(200))
    expect(result.remainingTokens).toBeGreaterThanOrEqual(afterConversations + 1)
  })

  it('drops the memories before lore, and never the scene state', () => {
    const result = yieldRecallToNewestLine({ parts, newestLineTokens: BUDGET * 2, remainingFor })
    expect(result.dropped).toEqual(['relevantConversations', 'interChar', 'relevant', 'recap', 'lore'])
    expect(result.text).toContain('The tavern is quiet.')
    expect(result.text).not.toContain('The river runs north.')
    expect(result.remainingTokens).toBeLessThan(BUDGET * 2)
  })
})
