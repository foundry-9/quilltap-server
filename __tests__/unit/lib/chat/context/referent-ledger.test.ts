/**
 * Tests for the trailing referent ledger and the closing echo of the user's line.
 */

import {
  buildClosingEcho,
  buildReferentLedger,
  CLOSING_ECHO_MAX_CHARS,
  REFERENT_LEDGER_WINDOW_LINES,
  type ReferentLedgerPerson,
} from '@/lib/chat/context/referent-ledger'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

const she = { subject: 'she', object: 'her', possessive: 'her' }
const he = { subject: 'he', object: 'him', possessive: 'his' }

const people: ReferentLedgerPerson[] = [
  { id: 'friday', name: 'Friday', pronouns: she, inRoom: true },
  { id: 'charlie', name: 'Charlie', pronouns: he, inRoom: true },
  { id: 'abigail', name: 'Abigail', aliases: ['Abby', 'The Fourth'], pronouns: she, inRoom: false },
  { id: 'vergil', name: 'Vergil', aliases: ['Gyro'], pronouns: he, inRoom: false },
  { id: 'greg', name: 'Greg', aliases: ['Doc'], pronouns: he, inRoom: false },
]

describe('buildReferentLedger', () => {
  it('lists the off-stage people from the last turns, most recently named first', () => {
    const ledger = buildReferentLedger({
      responderId: 'friday',
      people,
      lines: [
        {
          speaker: 'Friday',
          isResponder: true,
          content:
            'You told Greg before you told me. If you say I don\'t have a preference, Abigail will absolutely make that a formal finding. You\'ve seen how she documents.',
        },
        { speaker: 'Charlie', isResponder: false, content: '"When she\'s not scolding Vergil for his bedside manner."\n\nI grin.' },
      ],
    })

    const order = ['**Vergil**', '**Abigail**', '**Greg**'].map(n => ledger.indexOf(n))
    expect(order.every(i => i >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(ledger).toContain('**Abigail** (she/her; not in the room) — last named by you, in your last turn')
    expect(ledger).toContain('Abigail will absolutely make that a formal finding. You\'ve seen how she documents.')
    expect(ledger).toContain('**Vergil** (he/him; not in the room) — last named by Charlie, in the line you are answering')
  })

  it('leaves out the responder and the author of the latest line', () => {
    const ledger = buildReferentLedger({
      responderId: 'friday',
      people,
      lines: [
        { speaker: 'Friday', isResponder: true, content: 'Charlie, love. Friday is my name.' },
        { speaker: 'Charlie', isResponder: false, content: 'Friday, Charlie here. Abby says hello.' },
      ],
    })
    expect(ledger).not.toContain('**Friday**')
    expect(ledger).not.toContain('**Charlie**')
    expect(ledger).toContain('**Abigail**')
  })

  it('marks people in the room and counts lines back', () => {
    const ledger = buildReferentLedger({
      responderId: 'friday',
      people,
      lines: [
        { speaker: 'Asa', isResponder: false, content: 'Charlie said to wait.' },
        { speaker: 'Friday', isResponder: true, content: 'Then we wait.' },
        { speaker: 'Abigail', isResponder: false, content: 'Fine.' },
      ],
    })
    expect(ledger).toContain('**Charlie** (he/him; in the room) — last named by Asa, two lines back')
  })

  it('matches names and aliases case-sensitively, at word boundaries', () => {
    const ledger = buildReferentLedger({
      responderId: 'friday',
      people,
      lines: [{ speaker: 'Charlie', isResponder: false, content: 'Check the doc, then the Vergilian verses, then the greg-orian chant.' }],
    })
    expect(ledger).toBe('')

    const aliased = buildReferentLedger({
      responderId: 'friday',
      people,
      lines: [{ speaker: 'Charlie', isResponder: false, content: 'Ask Doc.' }],
    })
    expect(aliased).toContain('**Greg**')
  })

  it('only scans the window', () => {
    const lines = [
      { speaker: 'Charlie', isResponder: false, content: 'Abigail was here.' },
      ...Array.from({ length: REFERENT_LEDGER_WINDOW_LINES }, () => ({
        speaker: 'Charlie',
        isResponder: false,
        content: 'Nothing to see.',
      })),
    ]
    expect(buildReferentLedger({ responderId: 'friday', people, lines })).toBe('')
  })

  it('is empty with no lines', () => {
    expect(buildReferentLedger({ responderId: 'friday', people, lines: [] })).toBe('')
  })

  it('says so when pronouns are not recorded', () => {
    const ledger = buildReferentLedger({
      responderId: 'friday',
      people: [...people, { id: 'x', name: 'Sunny', inRoom: false }],
      lines: [{ speaker: 'Charlie', isResponder: false, content: 'Sunny called.' }],
    })
    expect(ledger).toContain('**Sunny** (pronouns not recorded; not in the room)')
  })
})

describe('buildReferentLedger with names that share a word', () => {
  const marie: ReferentLedgerPerson = { id: 'marie', name: 'Marie', pronouns: she, inRoom: true }
  const redCloud: ReferentLedgerPerson = {
    id: 'red-cloud',
    name: 'Marie Red Cloud',
    aliases: ['Unci', 'Grandma', 'Grandma Marie'],
    pronouns: she,
    inRoom: true,
  }
  const cast: ReferentLedgerPerson[] = [...people, marie, redCloud]
  const said = (content: string) => [{ speaker: 'Charlie', isResponder: false, content }]

  it('reads the longer name whole: Marie Red Cloud is not also Marie', () => {
    for (const content of ['Marie Red Cloud set the kettle on.', 'Ask Grandma Marie about it.']) {
      const ledger = buildReferentLedger({ responderId: 'friday', people: cast, lines: said(content) })
      expect(ledger).toContain('- **Marie Red Cloud** (she/her; in the room)')
      expect(ledger).not.toContain('- **Marie** (')
    }
  })

  it('reads a bare Marie as Marie, and each of them once in a line that names both', () => {
    const bare = buildReferentLedger({ responderId: 'friday', people: cast, lines: said('Marie laughed.') })
    expect(bare).toContain('- **Marie** (she/her; in the room)')
    expect(bare).not.toContain('- **Marie Red Cloud** (')

    const both = buildReferentLedger({ responderId: 'friday', people: cast, lines: said('Unci and Marie were both there.') })
    expect(both.match(/^- \*\*/gm)).toHaveLength(2)
    expect(both.indexOf('- **Marie** (')).toBeLessThan(both.indexOf('- **Marie Red Cloud** ('))
  })

  it('says which of two near-namesakes in reach a name means, once per pair', () => {
    const ledger = buildReferentLedger({
      responderId: 'friday',
      people: cast,
      lines: said('Marie Red Cloud looked at Marie.'),
    })
    expect(ledger).toContain('Names here that are close to one another:')
    const note = '- Marie and Marie Red Cloud are two different people. “Marie” on its own means Marie, never Marie Red Cloud.'
    expect(ledger.split(note)).toHaveLength(2)
  })

  it('tells the responder when the name is not theirs', () => {
    const asRedCloud = buildReferentLedger({ responderId: 'red-cloud', people: cast, lines: said('Marie, what do you think?') })
    expect(asRedCloud).toContain('- **Marie** (she/her; in the room)')
    expect(asRedCloud).toContain('- Marie is not you. “Marie” on its own means Marie, never you.')

    const asMarie = buildReferentLedger({ responderId: 'marie', people: cast, lines: said('Marie Red Cloud knows the old songs.') })
    expect(asMarie).toContain('- **Marie Red Cloud** (she/her; in the room)')
    expect(asMarie).toContain('- Marie Red Cloud is not you. “Marie” on its own means you, never Marie Red Cloud.')
  })

  it('keeps the responder’s own longer name from being read as someone else', () => {
    const ledger = buildReferentLedger({
      responderId: 'red-cloud',
      people: cast,
      lines: said('Marie Red Cloud, would you tell it?'),
    })
    expect(ledger).toBe('')
  })

  it('does not bring up a namesake the scene has nothing to do with', () => {
    const elsewhere = cast.map(p => (p.id === 'marie' ? { ...p, inRoom: false } : p))
    const ledger = buildReferentLedger({ responderId: 'friday', people: elsewhere, lines: said('Marie Red Cloud set the kettle on.') })
    expect(ledger).toContain('- **Marie Red Cloud** (')
    expect(ledger).not.toContain('close to one another')
    expect(ledger).not.toContain('Marie is')
  })

  it('gives a shared name to the one named it, even when the other answers to it', () => {
    const nicknamed = cast.map(p => (p.id === 'red-cloud' ? { ...p, aliases: ['Marie', 'Unci'] } : p))
    const ledger = buildReferentLedger({ responderId: 'friday', people: nicknamed, lines: said('Marie laughed.') })
    expect(ledger).toContain('- **Marie** (she/her; in the room)')
    expect(ledger).not.toContain('- **Marie Red Cloud** (')
    // One line for the pair, however many ways their names touch.
    expect(ledger.match(/^- Marie and Marie Red Cloud/gm)).toHaveLength(1)
  })

  it('says when someone else in reach answers to the very same name', () => {
    const doc: ReferentLedgerPerson = { id: 'doc', name: 'Doc', pronouns: he, inRoom: true }
    const withDoc = [...people.map(p => (p.id === 'greg' ? { ...p, inRoom: true } : p)), doc]
    const ledger = buildReferentLedger({ responderId: 'friday', people: withDoc, lines: said('Ask Doc.') })
    expect(ledger).toContain('- **Doc** (he/him; in the room)')
    expect(ledger).not.toContain('- **Greg** (')
    expect(ledger).toContain('- Doc and Greg both answer to “Doc”. On its own it means Doc.')

    const asGreg = buildReferentLedger({ responderId: 'greg', people: withDoc, lines: said('Ask Doc.') })
    expect(asGreg).toContain('- You and Doc both answer to “Doc”. On its own it means Doc, not you.')

    const gregAway = [...people, doc]
    expect(buildReferentLedger({ responderId: 'friday', people: gregAway, lines: said('Ask Doc.') })).not.toContain('both answer')
  })

  it('lists a name two people are tied for as either of them, with both cards', () => {
    const ethel: ReferentLedgerPerson = {
      id: 'ethel',
      name: 'Ethel',
      aliases: ['Grandma'],
      pronouns: she,
      inRoom: false,
      renderCard: () => '### Ethel\nCard for Ethel.',
    }
    const away = cast.map(p => (p.id === 'red-cloud' ? { ...p, inRoom: false, renderCard: () => '### Marie Red Cloud\nCard.' } : p))
    const ledger = buildReferentLedger({ responderId: 'friday', people: [...away, ethel], lines: said('Grandma is tired.') })
    expect(ledger).toContain(
      '- **Grandma** — either Marie Red Cloud (she/her; not in the room) or Ethel (she/her; not in the room); the name alone does not say which — last named by Charlie, in the line you are answering',
    )
    expect(ledger).toContain('### Ethel\nCard for Ethel.')
    expect(ledger).toContain('### Marie Red Cloud\nCard.')
  })

  it('gives a tied name to whoever is in the room', () => {
    const ethel: ReferentLedgerPerson = { id: 'ethel', name: 'Ethel', aliases: ['Grandma'], pronouns: she, inRoom: false }
    const ledger = buildReferentLedger({ responderId: 'friday', people: [...cast, ethel], lines: said('Grandma is tired.') })
    expect(ledger).toContain('- **Marie Red Cloud** (she/her; in the room)')
    expect(ledger).not.toContain('Ethel')
  })

  it('names the responder as "you" among those tied for a name', () => {
    const ethel: ReferentLedgerPerson = { id: 'ethel', name: 'Ethel', aliases: ['Grandma'], pronouns: she, inRoom: true }
    const ledger = buildReferentLedger({ responderId: 'ethel', people: [...cast, ethel], lines: said('Grandma is tired.') })
    expect(ledger).toContain('- **Grandma** — either Marie Red Cloud (she/her; in the room) or you; the name alone does not say which')
  })
})

describe('buildReferentLedger cards', () => {
  const withCards: ReferentLedgerPerson[] = people.map(p => ({
    ...p,
    renderCard: p.inRoom ? undefined : jest.fn(() => `### ${p.name}\nCard for ${p.name}.`),
  }))

  it('carries the cards of listed people who are not in the room, and only theirs', () => {
    const ledger = buildReferentLedger({
      responderId: 'friday',
      people: withCards,
      lines: [{ speaker: 'Asa', isResponder: false, content: 'Charlie and Abigail went to find Vergil.' }],
    })
    expect(ledger).toContain('Particulars of those not in the room')
    expect(ledger).toContain('### Abigail\nCard for Abigail.')
    expect(ledger).toContain('### Vergil\nCard for Vergil.')
    expect(ledger).not.toContain('### Charlie')
    const greg = withCards.find(p => p.id === 'greg')!
    expect(greg.renderCard).not.toHaveBeenCalled()
  })

  it('has no particulars block when everyone listed is in the room', () => {
    const ledger = buildReferentLedger({
      responderId: 'friday',
      people: withCards,
      lines: [{ speaker: 'Asa', isResponder: false, content: 'Charlie is here.' }],
    })
    expect(ledger).toContain('**Charlie**')
    expect(ledger).not.toContain('Particulars')
  })
})

describe('buildClosingEcho', () => {
  it('quotes the whole line under a header naming the speaker', () => {
    const echo = buildClosingEcho({ newUserMessage: '"When she\'s not scolding Vergil."\n\nI grin.', speakerName: 'Charlie' })
    expect(echo).toBe(
      '## The line you are answering\n\nWhat Charlie just said, which is what you are replying to:\n\n> "When she\'s not scolding Vergil."\n>\n> I grin.',
    )
  })

  it('is empty without a new user message', () => {
    expect(buildClosingEcho({ newUserMessage: undefined, speakerName: 'Charlie' })).toBe('')
    expect(buildClosingEcho({ newUserMessage: '   ', speakerName: 'Charlie' })).toBe('')
  })

  it('echoes only the closing paragraphs of a long line', () => {
    const opening = 'A'.repeat(CLOSING_ECHO_MAX_CHARS)
    const echo = buildClosingEcho({ newUserMessage: `${opening}\n\nThe last word.`, speakerName: 'Charlie' })
    expect(echo).toContain('The closing part of what Charlie just said')
    expect(echo).toContain('> The last word.')
    expect(echo).not.toContain(opening)
  })
})
