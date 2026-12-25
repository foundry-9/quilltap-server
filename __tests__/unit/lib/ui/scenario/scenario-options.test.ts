/**
 * The scenario dropdown's order: title order within each tier, groups kept in
 * the order first met.
 */

import { groupScenariosByGroup, sortCharacterScenarios, sortStoreScenarios } from '@/lib/ui/scenario/scenario-options'

const store = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  filename: name,
  path: `Scenarios/${name}.md`,
  isDefault: false,
  body: '',
  ...extra,
})

describe('sortStoreScenarios', () => {
  it('sorts by title, ignoring case and a leading "The", then by filename', () => {
    const list = [
      store('Voyage', { filename: 'b' }),
      store('The Attic'),
      store('cellar'),
      store('Voyage', { filename: 'a' }),
    ]
    expect(sortStoreScenarios(list).map((s) => `${s.name}/${s.filename}`)).toEqual([
      'The Attic/The Attic',
      'cellar/cellar',
      'Voyage/a',
      'Voyage/b',
    ])
    expect(list[0].name).toBe('Voyage')
  })
})

describe('sortCharacterScenarios', () => {
  it('sorts by title, settling a tie by id', () => {
    const list = [
      { id: '2', title: 'Market', content: '' },
      { id: '3', title: 'The Arbor', content: '' },
      { id: '1', title: 'Market', content: '' },
    ]
    expect(sortCharacterScenarios(list).map((s) => s.id)).toEqual(['3', '1', '2'])
  })
})

describe('groupScenariosByGroup', () => {
  it('gathers each group’s scenarios, sorted, in the order groups are met', () => {
    const of = (groupId: string, name: string) => store(name, { groupId, groupName: `Group ${groupId}` }) as never
    const grouped = groupScenariosByGroup([of('z', 'Picnic'), of('a', 'Ball'), of('z', 'Arrival')])
    expect(
      grouped.map((g) => [g.groupId, g.groupName, g.scenarios.map((s) => s.name)]),
    ).toEqual([
      ['z', 'Group z', ['Arrival', 'Picnic']],
      ['a', 'Group a', ['Ball']],
    ])
    expect(groupScenariosByGroup([])).toEqual([])
  })
})
