/** How Auto-Configure words each figure. */

import { formatValue } from '@/lib/ui/profiles/auto-configure-sources'
import type { AutoConfigureResult } from '@/lib/services/auto-configure.types'

const result = (over: Record<string, unknown>) => over as unknown as AutoConfigureResult

describe('formatValue', () => {
  it('says unknown for no value', () => {
    expect(formatValue('supportsImages', result({ supportsImages: null }))).toBe('unknown')
  })

  it('says yes or no', () => {
    expect(formatValue('supportsTools', result({ supportsTools: true }))).toBe('yes')
    expect(formatValue('isDangerousCompatible', result({ isDangerousCompatible: false }))).toBe('no')
  })

  it('groups large numbers', () => {
    expect(formatValue('maxContext', result({ maxContext: 200000 }))).toBe((200000).toLocaleString())
    expect(formatValue('temperature', result({ temperature: 0.7 }))).toBe('0.7')
  })

  it('names a capability, or shows one it does not know as it came', () => {
    expect(formatValue('capability', result({ capability: 'flagship' }))).toBe('Flagship')
    expect(formatValue('capability', result({ capability: 'titan' }))).toBe('titan')
  })

  it('shows other words as they are', () => {
    expect(formatValue('modelClass', result({ modelClass: 'Compact' }))).toBe('Compact')
  })
})
