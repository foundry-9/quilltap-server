/**
 * `recoveryKeyFileText` (`lib/ui/first-run/recovery-key-file`).
 */

import { recoveryKeyFileText } from '@/lib/ui/first-run/recovery-key-file'

const INVENTED_KEY = 'TESTKEY0nly+Invented/ForTheRecoveryScreen0000='

describe('recoveryKeyFileText', () => {
  it('names the file, the date, what it recovers and the key, and nothing else', () => {
    const text = recoveryKeyFileText(INVENTED_KEY, new Date('2026-03-04T12:00:00Z'))
    const lines = text.split('\n')
    expect(lines[0]).toBe('Quilltap recovery key, created 2026-03-04.')
    expect(lines[1]).toContain('quilltap.dbkey')
    expect(lines[2]).toBe('')
    expect(lines[3]).toBe(INVENTED_KEY)
    expect(text.endsWith('\n')).toBe(true)
    expect(lines).toHaveLength(5)
  })
})
