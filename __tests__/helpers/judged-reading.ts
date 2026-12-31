/**
 * A classifier's reading with the verdict a threshold gives it, for suites that
 * test the gatekeeper's two readers.
 */

import { judgeReading, type DangerReading } from '@/lib/services/dangerous-content/gatekeeper.service'

export function judged(reading: DangerReading, threshold: number): DangerReading & { verdict: 'clear' | 'flagged' | 'unknown' } {
  return { ...reading, verdict: judgeReading(reading, threshold) }
}
