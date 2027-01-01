/** How Auto-Configure words each figure. */

import { autoConfiguredMessage, formatValue } from '@/lib/ui/profiles/auto-configure-sources'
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

describe('autoConfiguredMessage', () => {
  const DONE = 'Profile auto-configured successfully'
  const SIMPLE = 'Profile auto-configured; this route has no native tool calling, so tools now use Simple JSON'
  const simple = result({ pseudoToolMode: 'simple-json' })

  it('says only that it is done when nothing was left alone', () => {
    expect(autoConfiguredMessage(result({ pseudoToolMode: null }), [])).toBe(DONE)
    expect(autoConfiguredMessage(undefined, [])).toBe(DONE)
    expect(autoConfiguredMessage(simple, [])).toBe(SIMPLE)
  })

  it('names what was left alone, by the names the form gives', () => {
    expect(autoConfiguredMessage(result({ pseudoToolMode: null }), ['temperature', 'topP', 'isDangerousCompatible'])).toBe(
      `${DONE}. Left exactly as found: Temperature, Top P, Uncensored.`,
    )
    expect(autoConfiguredMessage(simple, ['temperature'])).toBe(`${SIMPLE}. Left exactly as found: Temperature.`)
  })

  it('does not say that tools moved to Simple JSON when the tool format was left alone', () => {
    expect(autoConfiguredMessage(simple, ['pseudoToolMode'])).toBe(`${DONE}. Left exactly as found: Tool format.`)
  })
})
