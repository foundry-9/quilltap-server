/**
 * @jest-environment node
 */

/**
 * `sleepSync` (refactor 4.17 spec §5.8, Phase 10): blocks for at least the
 * time asked without spinning a core, and returns at once for nothing to wait.
 */

import { describe, it, expect } from '@jest/globals'
import { sleepSync } from '@/lib/utils/sleep'

describe('sleepSync', () => {
  it('blocks for at least the given time', () => {
    const start = performance.now()
    sleepSync(50)
    expect(performance.now() - start).toBeGreaterThanOrEqual(50)
  })

  it('does not spin a core while it waits', () => {
    const cpuBefore = process.cpuUsage()
    const start = performance.now()
    sleepSync(200)
    const wallMs = performance.now() - start
    const cpu = process.cpuUsage(cpuBefore)
    const cpuMs = (cpu.user + cpu.system) / 1000
    expect(wallMs).toBeGreaterThanOrEqual(200)
    // A busy-wait burns about as much CPU as wall time; a wait burns almost none.
    expect(cpuMs).toBeLessThan(wallMs / 4)
  })

  it.each([0, -5, Number.NaN])('returns at once for %p', (ms) => {
    const start = performance.now()
    sleepSync(ms)
    expect(performance.now() - start).toBeLessThan(20)
  })
})
