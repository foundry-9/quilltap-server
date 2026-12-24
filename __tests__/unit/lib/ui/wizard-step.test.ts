/**
 * `wizardStep` (`lib/ui/wizard-step`).
 */

import { wizardStep } from '@/lib/ui/wizard-step'

describe('wizardStep', () => {
  const ORDER = ['type', 'select', 'exporting', 'complete'] as const

  it('reports a one-based position and the order length', () => {
    expect(wizardStep(ORDER, 'type')).toEqual({ current: 1, total: 4 })
    expect(wizardStep(ORDER, 'exporting')).toEqual({ current: 3, total: 4 })
  })

  it('falls back to the first step for a step outside the order', () => {
    expect(wizardStep<string>(ORDER, 'options')).toEqual({ current: 1, total: 4 })
  })
})
