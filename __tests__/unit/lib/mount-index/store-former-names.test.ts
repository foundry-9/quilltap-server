/**
 * Former names and the reference matcher: a renamed store still answers to
 * the names it used to carry, and never by guessing.
 *
 *  1. A name some store holds now is nobody's former name.
 *  2. A former name belongs to one store: the last to give it up.
 *  3. A store's own current name is not among its former names.
 *
 * @jest-environment node
 */

import { cleanFormerNames, foldStoreName, planFormerNames, type FormerNameRow } from '@/lib/mount-index/store-names'
import { findStoreByRef, matchStoreRef } from '@/lib/mount-index/store-ref'

const store = (id: string, name: string, formerNames: string[] = []): FormerNameRow & { formerNames: string[] } => ({
  id,
  name,
  formerNames,
})

/** Apply renames and the plan, so a test reads the end state. */
function rename(stores: Array<FormerNameRow & { formerNames: string[] }>, renames: Array<{ id: string; to: string }>) {
  const plan = planFormerNames(stores, renames)
  return stores.map((s) => ({
    id: s.id,
    name: renames.find((r) => r.id === s.id)?.to ?? s.name,
    formerNames: plan.get(s.id) ?? s.formerNames,
  }))
}

describe('foldStoreName / cleanFormerNames', () => {
  it('folds case and surrounding space', () => {
    expect(foldStoreName('  Lore Book ')).toBe('lore book')
  })

  it('drops blanks, non-strings and names that fold alike', () => {
    expect(cleanFormerNames([' Lore ', 'lore', '', '   ', 7, null, 'Notes'])).toEqual(['Lore', 'Notes'])
    expect(cleanFormerNames(null)).toEqual([])
  })
})

describe('planFormerNames', () => {
  it('keeps the name a store gives up', () => {
    const after = rename([store('a', 'Novel Drafts'), store('b', 'Lore')], [{ id: 'a', to: 'Novel' }])
    expect(after).toEqual([
      { id: 'a', name: 'Novel', formerNames: ['Novel Drafts'] },
      { id: 'b', name: 'Lore', formerNames: [] },
    ])
  })

  it('records nothing when only the capitals change', () => {
    expect(planFormerNames([store('a', 'lore')], [{ id: 'a', to: 'Lore' }]).size).toBe(0)
  })

  it('forgets a former name the store takes back', () => {
    const [a] = rename([store('a', 'Novel', ['Novel Drafts'])], [{ id: 'a', to: 'novel drafts' }])
    expect(a.formerNames).toEqual(['Novel'])
  })

  it('takes a former name away from a store when another store takes the name', () => {
    const after = rename(
      [store('a', 'Novel', ['Novel Drafts']), store('b', 'Scratch')],
      [{ id: 'b', to: 'Novel Drafts' }],
    )
    expect(after).toEqual([
      { id: 'a', name: 'Novel', formerNames: [] },
      { id: 'b', name: 'Novel Drafts', formerNames: ['Scratch'] },
    ])
  })

  it('gives a former name to the last store that gave it up', () => {
    // A held "Lore" first; B took it later and now gives it up too.
    const after = rename([store('a', 'Old Lore', ['Lore']), store('b', 'Lore')], [{ id: 'b', to: 'New Lore' }])
    expect(after).toEqual([
      { id: 'a', name: 'Old Lore', formerNames: [] },
      { id: 'b', name: 'New Lore', formerNames: ['Lore'] },
    ])
  })

  it('handles two stores swapping names', () => {
    const after = rename(
      [store('a', 'Tester Character Vault'), store('b', 'Tester Character Vault (2)')],
      [
        { id: 'a', to: 'Tester Version 2026-09-01T100000Z Store' },
        { id: 'b', to: 'Tester Character Vault' },
      ],
    )
    // B now holds A's old name, so it is nobody's former name.
    expect(after).toEqual([
      { id: 'a', name: 'Tester Version 2026-09-01T100000Z Store', formerNames: [] },
      { id: 'b', name: 'Tester Character Vault', formerNames: ['Tester Character Vault (2)'] },
    ])
  })

  it('repairs rows that drifted from the rules, with no renames', () => {
    const plan = planFormerNames([
      store('a', 'Novel', ['Lore', ' Novel ', 'lore']), // a name held by B, its own name, a duplicate
      store('b', 'Lore'),
    ])
    expect(Object.fromEntries(plan)).toEqual({ a: [] })
  })

  it('changes nothing when every row already conforms', () => {
    expect(planFormerNames([store('a', 'Novel', ['Novel Drafts']), store('b', 'Lore')]).size).toBe(0)
  })

  it('ignores a rename of a store it was not given', () => {
    expect(planFormerNames([store('a', 'Novel')], [{ id: 'gone', to: 'Anything' }]).size).toBe(0)
  })
})

describe('matchStoreRef', () => {
  const stores = [
    store('11111111-1111-4111-8111-111111111111', 'Novel', ['Novel Drafts', 'Scratchpad']),
    store('22222222-2222-4222-8222-222222222222', 'Lore'),
  ]

  it('matches the current name, ignoring case and surrounding space', () => {
    expect(matchStoreRef('  lORE ', stores)).toEqual({ store: stores[1], via: 'name' })
  })

  it('matches the id', () => {
    expect(matchStoreRef(stores[0].id, stores)).toEqual({ store: stores[0], via: 'id' })
  })

  it('matches a name the store used to carry', () => {
    expect(matchStoreRef('novel drafts', stores)).toEqual({ store: stores[0], via: 'former-name' })
    expect(findStoreByRef('Scratchpad', stores)).toBe(stores[0])
  })

  it('prefers the store that holds a name now over one that used to', () => {
    // Should the rules ever be broken on disk, the holder still wins.
    const drifted = [store('a', 'Old Lore', ['Lore']), store('b', 'Lore')]
    expect(matchStoreRef('Lore', drifted)?.store.id).toBe('b')
  })

  it('matches nothing when two stores claim one former name', () => {
    const drifted = [store('a', 'One', ['Shared']), store('b', 'Two', ['shared'])]
    expect(matchStoreRef('Shared', drifted)).toBeNull()
  })

  it('cannot match a store left out of the list by any of its names', () => {
    const reachable = [stores[1]]
    expect(matchStoreRef('Novel', reachable)).toBeNull()
    expect(matchStoreRef('Novel Drafts', reachable)).toBeNull()
    expect(matchStoreRef(stores[0].id, reachable)).toBeNull()
  })

  it('matches nothing for an empty or missing reference', () => {
    expect(matchStoreRef('', stores)).toBeNull()
    expect(matchStoreRef('   ', stores)).toBeNull()
    expect(matchStoreRef(undefined, stores)).toBeNull()
    expect(matchStoreRef(null, stores)).toBeNull()
  })

  it('tolerates stores with no former names recorded', () => {
    expect(matchStoreRef('Nothing', [{ id: 'x', name: 'Plain' }, { id: 'y', name: 'Other', formerNames: null }])).toBeNull()
  })
})
