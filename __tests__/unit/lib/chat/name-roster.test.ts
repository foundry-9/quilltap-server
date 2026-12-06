/**
 * Tests for the name roster: one matcher over everyone's names, each stretch
 * of text given to one person.
 */

import {
  buildNameRoster,
  hitAt,
  longerTerms,
  mayMean,
  scanNames,
  shorterTerms,
  type RosterPerson,
} from '@/lib/chat/name-roster'

const marie: RosterPerson = { id: 'marie', name: 'Marie' }
const redCloud: RosterPerson = {
  id: 'red-cloud',
  name: 'Marie Red Cloud',
  aliases: ['Unci', 'Wiyówiŋyaŋ', 'Grandma', 'Grandma Marie'],
}

const owners = (text: string, people: RosterPerson[], opts?: { caseInsensitive?: boolean }) =>
  scanNames(text, buildNameRoster(people, opts)).map(h => [h.text, h.term.owner?.id ?? null])

describe('buildNameRoster / scanNames', () => {
  it('reads the longest name and gives it to one person', () => {
    expect(owners('Marie Red Cloud set the kettle on.', [marie, redCloud])).toEqual([['Marie Red Cloud', 'red-cloud']])
    expect(owners('Ask Grandma Marie about it.', [marie, redCloud])).toEqual([['Grandma Marie', 'red-cloud']])
    expect(owners('Marie laughed.', [marie, redCloud])).toEqual([['Marie', 'marie']])
  })

  it('reads each name in a line once, in order', () => {
    expect(owners('Unci and Marie met Marie Red Cloud’s sister, Wiyówiŋyaŋ said.', [marie, redCloud])).toEqual([
      ['Unci', 'red-cloud'],
      ['Marie', 'marie'],
      ['Marie Red Cloud', 'red-cloud'],
      ['Wiyówiŋyaŋ', 'red-cloud'],
    ])
  })

  it('falls back to the shorter name when the longer one does not end there', () => {
    expect(owners('Marie Red Cloudy skies.', [marie, redCloud])).toEqual([['Marie', 'marie']])
  })

  it('is case-sensitive and letter-bounded unless told otherwise', () => {
    expect(owners('marie and Maries and Unci', [marie, redCloud])).toEqual([['Unci', 'red-cloud']])
    expect(owners('marie red cloud and MARIE', [marie, redCloud], { caseInsensitive: true })).toEqual([
      ['marie red cloud', 'red-cloud'],
      ['MARIE', 'marie'],
    ])
  })

  it('gives a shared term to the one named it over the one who answers to it', () => {
    const nicknamed: RosterPerson = { ...redCloud, aliases: ['Marie', 'Unci'], inRoom: true }
    const roster = buildNameRoster([nicknamed, marie])
    const [hit] = scanNames('Marie laughed.', roster)
    expect(hit.term.owner?.id).toBe('marie')
    expect(hit.term.outranked.map(p => p.id)).toEqual(['red-cloud'])
  })

  it('gives a term held the same way to whoever is in the room', () => {
    const ethel: RosterPerson = { id: 'ethel', name: 'Ethel', aliases: ['Grandma'], inRoom: false }
    const roster = buildNameRoster([{ ...redCloud, inRoom: true }, ethel])
    const [hit] = scanNames('Grandma is tired.', roster)
    expect(hit.term.owner?.id).toBe('red-cloud')
    expect(hit.term.outranked.map(p => p.id)).toEqual(['ethel'])
  })

  it('gives a name to the live character over an archived namesake, but not over one in the room', () => {
    const live: RosterPerson = { id: 'live', name: 'Odette' }
    const tombstone: RosterPerson = { id: 'old', name: 'Odette', archived: true }
    const [hit] = scanNames('Odette called.', buildNameRoster([tombstone, live]))
    expect(hit.term.owner?.id).toBe('live')
    expect(hit.term.outranked.map(p => p.id)).toEqual(['old'])

    const twoLive = buildNameRoster([live, { id: 'twin', name: 'Odette' }])
    expect(scanNames('Odette called.', twoLive)[0].term.owner).toBeNull()

    // An alias held by someone live does not beat an archived character's name.
    const nick: RosterPerson = { id: 'nick', name: 'Olivia', aliases: ['Odette'] }
    expect(scanNames('Odette called.', buildNameRoster([tombstone, nick]))[0].term.owner?.id).toBe('old')
  })

  it('leaves a term nobody outranks anybody for unowned, with everyone tied', () => {
    const ethel: RosterPerson = { id: 'ethel', name: 'Ethel', aliases: ['Grandma'], inRoom: true }
    const roster = buildNameRoster([{ ...redCloud, inRoom: true }, ethel])
    const [hit] = scanNames('Grandma is tired.', roster)
    expect(hit.term.owner).toBeNull()
    expect(hit.term.contenders.map(p => p.id).sort()).toEqual(['ethel', 'red-cloud'])
    expect(mayMean(hit.term, 'ethel')).toBe(true)
    expect(mayMean(hit.term, 'marie')).toBe(false)
  })

  it('counts a person listed twice once, by the strongest way they hold the term', () => {
    const roster = buildNameRoster([
      { id: 'doc', name: 'Greg', aliases: ['Doc'] },
      { id: 'doc', name: 'Doc' },
    ])
    const [hit] = scanNames('Ask Doc.', roster)
    expect(hit.term.owner?.id).toBe('doc')
    expect(hit.term.outranked).toEqual([])
  })

  it('has nothing to read with no usable names or no text', () => {
    const empty = buildNameRoster([{ id: 'x', name: '  ', aliases: [null, ''] }])
    expect(empty.regex).toBeNull()
    expect(scanNames('Marie', empty)).toEqual([])
    expect(scanNames('', buildNameRoster([marie]))).toEqual([])
    expect(scanNames(null, buildNameRoster([marie]))).toEqual([])
  })

  it('can be scanned again from the start', () => {
    const roster = buildNameRoster([marie, redCloud])
    expect(scanNames('Marie. Unci.', roster)).toHaveLength(2)
    expect(scanNames('Marie. Unci.', roster)).toHaveLength(2)
  })
})

describe('hitAt', () => {
  it('finds the name read at an offset', () => {
    const hits = scanNames('Ask Marie Red Cloud.', buildNameRoster([marie, redCloud]))
    expect(hitAt(hits, 4)?.text).toBe('Marie Red Cloud')
    expect(hitAt(hits, 10)?.text).toBe('Marie Red Cloud')
    expect(hitAt(hits, 0)).toBeNull()
  })
})

describe('longerTerms / shorterTerms', () => {
  const roster = buildNameRoster([marie, redCloud])

  it('lists the longer names a name sits inside', () => {
    expect(longerTerms(roster, 'Marie').map(t => t.text).sort()).toEqual(['Grandma Marie', 'Marie Red Cloud'])
    expect(longerTerms(roster, 'Grandma').map(t => t.text)).toEqual(['Grandma Marie'])
    expect(longerTerms(roster, 'Unci')).toEqual([])
  })

  it('lists the shorter names inside a name', () => {
    expect(shorterTerms(roster, 'Marie Red Cloud').map(t => t.text)).toEqual(['Marie'])
    expect(shorterTerms(roster, 'Grandma Marie').map(t => t.text).sort()).toEqual(['Grandma', 'Marie'])
    expect(shorterTerms(roster, 'Marie')).toEqual([])
  })

  it('goes by whole words, not letters', () => {
    const other = buildNameRoster([{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Annabel Lee' }, { id: 'c', name: 'Mary Ann' }])
    expect(longerTerms(other, 'Ann').map(t => t.text)).toEqual(['Mary Ann'])
    expect(shorterTerms(other, 'Annabel Lee')).toEqual([])
  })
})
