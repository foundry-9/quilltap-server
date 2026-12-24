/**
 * Whose wardrobe the Workbench looks at: the select's value, and the origin and
 * name the screen speaks of it by.
 */

import {
  BROWSING_WORDS,
  NONE_VALUE,
  decodeWardrobeVantage,
  encodeWardrobeVantage,
  wardrobeVantageName,
  wardrobeVantageOrigin,
} from '@/lib/ui/custom-tools/vantage'
import type { CustomToolDestinations } from '@/lib/pascal/workbench.types'
import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types'

const destinations = {
  characters: [{ characterId: 'c1', characterName: 'Ottoline' }],
  projects: [{ projectId: 'p1', projectName: 'Windmill' }],
  groups: [{ groupId: 'g1', groupName: 'Rowers' }],
} as unknown as CustomToolDestinations

const none: WardrobeVantage = { kind: 'none' }
const char = (characterId: string): WardrobeVantage => ({ kind: 'character', characterId })
const box = (scope: 'general' | 'project' | 'group' | 'character', id: string | null): WardrobeVantage => ({
  kind: 'container',
  container: { scope, id },
})

describe('the select value', () => {
  it.each<[WardrobeVantage, string]>([
    [none, NONE_VALUE],
    [char('c1'), 'char:c1'],
    [box('project', 'p1'), 'project:p1'],
    [box('general', null), 'general:'],
  ])('round-trips %j', (vantage, value) => {
    expect(encodeWardrobeVantage(vantage)).toBe(value)
    expect(decodeWardrobeVantage(value)).toEqual(vantage)
  })

  it.each(['', 'none', 'char:', 'project:', 'attic:1'])('reads the mangled %j as none', (value) => {
    expect(decodeWardrobeVantage(value)).toEqual(none)
  })
})

describe('the origin and name', () => {
  it('has neither for none', () => {
    expect(wardrobeVantageOrigin(none, destinations)).toBeNull()
    expect(wardrobeVantageName(none, destinations)).toBeNull()
  })

  it.each<[WardrobeVantage, object, string]>([
    [char('c1'), { scope: 'character', id: 'c1', name: 'Ottoline' }, 'Ottoline'],
    [box('general', null), { scope: 'general', id: null, name: 'Quilltap General' }, 'Quilltap General'],
    [box('project', 'p1'), { scope: 'project', id: 'p1', name: 'Windmill' }, 'Windmill'],
    [box('group', 'g1'), { scope: 'group', id: 'g1', name: 'Rowers' }, 'Rowers'],
  ])('names %j', (vantage, origin, name) => {
    expect(wardrobeVantageOrigin(vantage, destinations)).toEqual(origin)
    expect(wardrobeVantageName(vantage, destinations)).toBe(name)
  })

  it('stands in for a name the destinations do not list', () => {
    expect(wardrobeVantageName(char('gone'), destinations)).toBe('this character')
    expect(wardrobeVantageName(box('project', 'gone'), destinations)).toBe('this project')
    expect(wardrobeVantageName(box('group', 'gone'), undefined)).toBe('this group')
    expect(wardrobeVantageName(box('project', 'p1'), undefined)).toBe('this project')
    expect(wardrobeVantageName(box('character', 'c1'), destinations)).toBe('this character')
    expect(wardrobeVantageName(char('c1'), undefined)).toBe('this character')
  })

  it('speaks of each kind of browsing in its own nouns', () => {
    expect(BROWSING_WORDS.wardrobe.things).toBe('garments')
    expect(BROWSING_WORDS.inventory.shared).toBe('Shared inventories')
    expect(BROWSING_WORDS.both.stores).toBe('wardrobes and inventories')
  })
})
