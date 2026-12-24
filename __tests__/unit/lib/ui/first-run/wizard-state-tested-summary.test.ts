/**
 * `testedSummary` (`lib/ui/first-run/wizard-state`).
 */

import { testedSummary } from '@/lib/ui/first-run/wizard-state'

describe('testedSummary', () => {
  it('names exactly what was tested', () => {
    expect(testedSummary(false, false)).toBe('Chat works')
    expect(testedSummary(true, false)).toBe('Chat and the background model work')
    expect(testedSummary(false, true)).toBe('Chat and embeddings work')
    expect(testedSummary(true, true)).toBe('Chat, the background model and embeddings work')
  })
})
