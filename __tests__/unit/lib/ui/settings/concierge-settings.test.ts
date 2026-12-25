/** The Concierge's stored settings with defaults filled in, partial updates, and the desk's pickers. */

import { DEFAULT_CONCIERGE_SETTINGS as D, type ConciergeSettings } from '@/lib/ui/settings/chat-settings-options'
import {
  mergeConciergeSettings,
  mergeConciergeUpdate,
  profileLabel,
  withSelected,
} from '@/lib/ui/settings/concierge-settings'

/** A top-level key and one key of each nested object, set to other than their defaults. */
const topKey = Object.keys(D).find((k) => k !== 'display' && k !== 'preScreen') as keyof ConciergeSettings
const [displayA, displayB] = Object.keys(D.display)
const [screenA, screenB] = Object.keys(D.preScreen)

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

describe('mergeConciergeUpdate', () => {
  const stored = {
    ...D,
    [topKey]: 'stored',
    display: { ...D.display, [displayA]: 'kept' },
    preScreen: { ...D.preScreen, [screenA]: 'kept' },
  } as unknown as ConciergeSettings

  it('lays a nested change over what is stored', () => {
    const out = mergeConciergeUpdate(stored, {
      display: { [displayB]: 'new' },
      preScreen: { [screenB]: 'new' },
    } as never)
    expect(out[topKey]).toBe('stored')
    expect(out.display).toEqual({ ...D.display, [displayA]: 'kept', [displayB]: 'new' })
    expect(out.preScreen).toEqual({ ...D.preScreen, [screenA]: 'kept', [screenB]: 'new' })
  })

  it('lays a top-level change over it and keeps the nested objects', () => {
    const out = mergeConciergeUpdate(stored, { [topKey]: 'new' } as never)
    expect(out[topKey]).toBe('new')
    expect(out.display).toEqual(stored.display)
    expect(out.preScreen).toEqual(stored.preScreen)
  })

  it('starts from the defaults when nothing is stored', () => {
    expect(mergeConciergeUpdate(undefined, {})).toEqual(D)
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
