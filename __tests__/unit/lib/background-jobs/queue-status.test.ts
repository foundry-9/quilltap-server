/**
 * `chipSummary` (`lib/background-jobs/queue-status`).
 */

import { chipSummary } from '@/lib/background-jobs/queue-status'

describe('chipSummary', () => {
  it('says nothing is running rather than nothing at all', () => {
    expect(chipSummary('Memory', 0, 0)).toBe('Memory: nothing running')
    expect(chipSummary('Memory', 2, 0)).toBe('Memory: 2 running')
    expect(chipSummary('Memory', 2, 1)).toBe('Memory: 2 running, 1 failed')
    expect(chipSummary('Memory', 0, 4)).toBe('Memory: nothing running, 4 failed')
  })
})
