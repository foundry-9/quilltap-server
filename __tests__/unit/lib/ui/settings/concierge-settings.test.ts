/** The Concierge's stored settings with defaults filled in, and the desk's pickers. */

import { DEFAULT_CONCIERGE_SETTINGS as D, type ConciergeSettings } from '@/lib/ui/settings/chat-settings-options'
import {
  mergeConciergeSettings,
  profileLabel,
  withSelected,
} from '@/lib/ui/settings/concierge-settings'

/** A top-level key and one key of each nested object, set to other than their defaults. */
const topKey = Object.keys(D).find((k) => k !== 'display' && k !== 'preScreen') as keyof ConciergeSettings
const [displayA] = Object.keys(D.display)
const [screenA] = Object.keys(D.preScreen)

describe('mergeConciergeSettings', () => {
  it.each([undefined, null, {}])('is the defaults for %j', (stored) => {
    expect(mergeConciergeSettings(stored)).toEqual(D)
  })

  it('keeps what is stored and fills the rest, nested objects included', () => {
    const merged = mergeConciergeSettings({
      [topKey]: 'stored',
      display: { [displayA]: 'd' },
      preScreen: { [screenA]: 'p' },
    } as never)
    expect(merged[topKey]).toBe('stored')
    expect(merged.display).toEqual({ ...D.display, [displayA]: 'd' })
    expect(merged.preScreen).toEqual({ ...D.preScreen, [screenA]: 'p' })
  })
})

describe('the desk’s pickers', () => {
  const a = { id: 'a', name: 'Alpha', provider: 'ACME', modelName: 'm-1' }
  const b = { id: 'b', name: 'Beta', provider: 'ACME' }

  it('still shows a stored choice that is off the list', () => {
    expect(withSelected([a], [a, b], 'b')).toEqual([a, b])
  })

  it.each([undefined, null, '', 'a', 'gone'])('adds nothing for %j', (selected) => {
    expect(withSelected([a], [a, b], selected)).toStrictEqual([a])
  })

  it('labels a profile with its provider and model', () => {
    expect(profileLabel(a)).toBe('Alpha (ACME • m-1)')
    expect(profileLabel(b)).toBe('Beta (ACME)')
  })
})
