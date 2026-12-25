/** A Run Tool parameter chosen from a list: option text, filtering and grouping. */

import { groupOptions, matches, optionText, sameValue } from '@/lib/ui/salon/choice-list'

describe('choice list', () => {
  it('compares a value with its option by text', () => {
    expect(sameValue(3, '3')).toBe(true)
    expect(sameValue('a', 'b')).toBe(false)
  })

  it('writes the detail after the label', () => {
    expect(optionText({ value: 'v', label: 'Thing' })).toBe('Thing')
    expect(optionText({ value: 'v', label: 'Thing', detail: 'carried now' })).toBe('Thing — carried now')
  })

  it('filters on label, detail, group and value, ignoring the option’s case', () => {
    const option = { value: 'Notes/a.md', label: 'Ledger', detail: 'Carried', group: 'Study' }
    for (const term of ['ledg', 'carried', 'study', 'notes/a']) expect(matches(option, term)).toBe(true)
    expect(matches(option, 'attic')).toBe(false)
    expect(matches({ value: 'v', label: 'L' }, 'undefined')).toBe(false)
  })

  it('gathers neighbours under one heading, keeping list order and each place', () => {
    const [a, b, c, d] = [
      { value: 'a', label: 'a' },
      { value: 'b', label: 'b', group: 'G' },
      { value: 'c', label: 'c', group: 'G' },
      { value: 'd', label: 'd' },
    ]
    expect(groupOptions([a, b, c, d])).toEqual([
      { group: undefined, entries: [{ option: a, at: 0 }] },
      { group: 'G', entries: [{ option: b, at: 1 }, { option: c, at: 2 }] },
      { group: undefined, entries: [{ option: d, at: 3 }] },
    ])
    expect(groupOptions([])).toEqual([])
  })
})
