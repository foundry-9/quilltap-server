/**
 * What the model manager shows of a model: how far a download has come and the
 * line of details.
 */

import { BUSY_POLL_MS, BUSY_STATUSES, IDLE_POLL_MS, downloadPercent, modelDetails } from '@/lib/ui/profiles/model-manager'

const percent = (doneBytes: number, totalBytes: number) => downloadPercent({ download: { doneBytes, totalBytes } } as any)

describe('downloadPercent', () => {
  it('rounds down and never passes a hundred', () => {
    expect(percent(1, 4)).toBe(25)
    expect(percent(999, 1000)).toBe(99)
    expect(percent(12, 10)).toBe(100)
    expect(percent(0, 10)).toBe(0)
  })

  it('is unknown without a download or a total', () => {
    expect(downloadPercent({} as any)).toBeNull()
    expect(percent(5, 0)).toBeNull()
    expect(percent(5, -1)).toBeNull()
  })
})

describe('modelDetails', () => {
  it('joins what is known of the model', () => {
    const line = modelDetails({ contextLength: 32768, sizeBytes: 1536, supportsImages: true } as any)
    expect(line).toBe(`${(32768).toLocaleString()} tokens of context · 1.5 KB · reads images`)
  })

  it('leaves out what is not known', () => {
    expect(modelDetails({} as any)).toBe('')
    expect(modelDetails({ sizeBytes: 2048 } as any)).toBe('2.0 KB')
    expect(modelDetails({ contextLength: 0, supportsImages: true } as any)).toBe('reads images')
  })
})

describe('polling', () => {
  it('counts an arriving or warming model as busy and asks more often then', () => {
    expect([...BUSY_STATUSES].sort()).toEqual(['downloading', 'loading'])
    expect(BUSY_POLL_MS).toBeLessThan(IDLE_POLL_MS)
  })
})
