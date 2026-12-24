/**
 * What the Settings page works out as it is searched, narrowed by persona and
 * opened: the passing cards, the flattened list, the group counts and the open
 * set, against the real card registry.
 */

import {
  countCardsByGroup,
  filterSettingsCards,
  initialOpenCards,
  toggled,
  visibleCardsFor,
  withFocus,
} from '@/lib/settings/page-state'
import { SETTINGS_CARDS, getSettingsCard } from '@/lib/settings/registry'

const personaName = (persona: string) => (persona === 'saquel' ? 'Zanzibar' : persona)
const ids = (cards: ReadonlyArray<{ id: string }> | null) => cards?.map((c) => c.id) ?? null

describe('filterSettingsCards', () => {
  it('is off when nothing is searched and no persona chosen', () => {
    expect(filterSettingsCards('', null, personaName)).toBeNull()
    expect(filterSettingsCards('   ', null, personaName)).toBeNull()
  })

  it('searches, with the persona names the theme gives', () => {
    const found = ids(filterSettingsCards('zanzibar', null, personaName))
    expect(found).toContain('api-keys')
    expect(found).not.toContain('providers')
  })

  it('narrows to one persona, with or without a search', () => {
    const lensed = filterSettingsCards('', 'forge', personaName)!
    expect(lensed.length).toBeGreaterThan(1)
    expect(lensed.every((c) => c.persona === 'forge')).toBe(true)
    expect(ids(lensed)).toEqual(SETTINGS_CARDS.filter((c) => c.persona === 'forge').map((c) => c.id))

    const both = ids(filterSettingsCards('courier', 'forge', personaName))
    expect(both).toContain('connection-profiles')
    expect(both!.length).toBeLessThan(lensed.length)
    expect(ids(filterSettingsCards('courier', 'saquel', personaName))).toEqual([])
  })
})

describe('visibleCardsFor and countCardsByGroup', () => {
  const card = (id: string) => getSettingsCard(id)!

  it('folds a hosted card into its host only when the host also passes', () => {
    expect(ids(visibleCardsFor([card('providers'), card('api-keys'), card('cheap-llm')]))).toEqual([
      'providers',
      'cheap-llm',
    ])
    expect(ids(visibleCardsFor([card('api-keys')]))).toEqual(['api-keys'])
    expect(visibleCardsFor(null)).toBeNull()
  })

  it('counts the visible cards in each group', () => {
    const other = SETTINGS_CARDS.find((c) => c.group !== 'connections')!
    const counts = countCardsByGroup([card('providers'), card('cheap-llm'), other])
    expect(counts.get('connections')).toBe(2)
    expect(counts.get(other.group)).toBe(1)
    expect(countCardsByGroup(null).size).toBe(0)
  })
})

describe('the open cards', () => {
  it('adds and removes, keeping the same set when nothing changes', () => {
    const set = new Set(['a'])
    expect(toggled(set, 'a', true)).toBe(set)
    expect(toggled(set, 'b', false)).toBe(set)
    expect([...toggled(set, 'b', true)]).toEqual(['a', 'b'])
    expect([...toggled(set, 'a', false)]).toEqual([])
    expect([...set]).toEqual(['a'])
  })

  it('opens a focused card, or its host, and ignores an unknown address', () => {
    const empty = new Set<string>()
    expect([...withFocus(empty, 'cheap-llm')]).toEqual(['cheap-llm'])
    expect([...withFocus(empty, 'api-keys')]).toEqual(['providers'])
    expect(withFocus(empty, 'no-such-card')).toBe(empty)
    expect(withFocus(empty, null)).toBe(empty)
  })

  it("starts with the registry's open cards and the addressed one", () => {
    const defaults = SETTINGS_CARDS.filter((c) => c.defaultOpen).map((c) => c.id)
    expect(defaults).toContain('providers')
    expect([...initialOpenCards(null)]).toEqual(defaults)
    expect([...initialOpenCards('cheap-llm')]).toEqual([...defaults, 'cheap-llm'])
  })
})
