/**
 * `hasTypedNewChatWork` (`lib/ui/new-chat/new-chat-form`).
 */

import { hasTypedNewChatWork } from '@/lib/ui/new-chat/new-chat-form'
import type { NewChatFormState } from '@/lib/ui/new-chat/types'
import type { TimestampConfig } from '@/lib/schemas/types'

describe('hasTypedNewChatWork (#619)', () => {
  const base = { scenario: '', timestampConfig: null } as unknown as NewChatFormState
  const ts = (over: Partial<TimestampConfig> = {}): TimestampConfig =>
    ({ mode: 'START_ONLY', format: 'FRIENDLY', useFictionalTime: false, autoPrepend: true, intervalMinutes: 15, ...over }) as TimestampConfig

  it('is false for an untouched form', () => {
    expect(hasTypedNewChatWork(base, null)).toBe(false)
  })

  it('is true once scenario notes are typed', () => {
    expect(hasTypedNewChatWork({ ...base, scenario: 'A rainy quay at dusk.' }, null)).toBe(true)
    expect(hasTypedNewChatWork({ ...base, scenario: '   ' }, null)).toBe(false)
  })

  it('counts a typed date-and-time field, not a changed choice', () => {
    expect(hasTypedNewChatWork({ ...base, timestampConfig: ts({ customFormat: 'yyyy' }) }, ts())).toBe(true)
    expect(hasTypedNewChatWork({ ...base, timestampConfig: ts({ fictionalBaseTimestamp: '1925-06-01T20:00' }) }, null)).toBe(true)
    expect(hasTypedNewChatWork({ ...base, timestampConfig: ts({ mode: 'EVERY_MESSAGE' }) }, ts())).toBe(false)
    // What the dialog opened with is not typed work.
    expect(hasTypedNewChatWork({ ...base, timestampConfig: ts({ timezone: 'Europe/Paris' }) }, ts({ timezone: 'Europe/Paris' }))).toBe(false)
  })
})
