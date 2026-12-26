/**
 * `decideAdmission` — every branch, table-driven (memory refactor Phase C).
 *
 * Pure: neighbours go in hydrated, an action comes out. Covers the threshold
 * bands, the subject / kind / source filters, the date guard over every close
 * neighbour (not only rank 1), the digest redirect, and cold promotion.
 */

import { decideAdmission, type AdmissionCandidateView } from '../admission/decide'
import type { AdmissionAction, AdmissionNeighbour } from '../admission/types'
import { ADMISSION_THRESHOLDS, ADMISSION_THRESHOLDS_TFIDF } from '../settings-defaults'
import type { Memory } from '@/lib/schemas/types'

const HOLDER = 'char-holder'
const BOB = 'char-bob'

function mem(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    characterId: HOLDER,
    content: `content ${id}`,
    summary: `summary ${id}`,
    keywords: [],
    tags: [],
    importance: 0.5,
    aboutCharacterId: null,
    source: 'AUTO',
    kind: 'semantic',
    reinforcementCount: 1,
    relatedMemoryIds: [],
    reinforcedImportance: 0.5,
    tier: 'hot',
    supersededById: null,
    consolidatedFrom: [],
    entities: [],
    occurredAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Memory
}

function n(memory: Memory, cosine: number, extra: Partial<AdmissionNeighbour> = {}): AdmissionNeighbour {
  return { memory, cosine, ...extra }
}

const AUTO_SELF: AdmissionCandidateView = {
  holderId: HOLDER,
  aboutId: null,
  kind: 'semantic',
  source: 'AUTO',
  occurredAt: null,
  content: 'content',
}

function decide(neighbours: AdmissionNeighbour[], candidate: Partial<AdmissionCandidateView> = {}): AdmissionAction {
  return decideAdmission({
    candidate: { ...AUTO_SELF, ...candidate },
    neighbours,
    thresholds: ADMISSION_THRESHOLDS,
  }).action
}

describe('decideAdmission — threshold bands', () => {
  const cases: Array<[string, AdmissionNeighbour[], AdmissionAction]> = [
    ['no neighbours → insert', [], { kind: 'insert' }],
    ['all below related → insert', [n(mem('a'), 0.69)], { kind: 'insert' }],
    ['related band → insert-linked', [n(mem('a'), 0.70)], { kind: 'insert-linked', linkTo: ['a'], reason: 'band' }],
    ['just under reinforce → insert-linked', [n(mem('a'), 0.8499)], { kind: 'insert-linked', linkTo: ['a'], reason: 'band' }],
    ['reinforce band → reinforce', [n(mem('a'), 0.85)], { kind: 'reinforce', into: 'a' }],
    ['just under near-duplicate → reinforce', [n(mem('a'), 0.8999)], { kind: 'reinforce', into: 'a' }],
    ['near-duplicate → absorb', [n(mem('a'), 0.90)], { kind: 'absorb', into: 'a' }],
    [
      'several band rows all link, best first',
      [n(mem('b'), 0.72), n(mem('a'), 0.81), n(mem('c'), 0.5)],
      { kind: 'insert-linked', linkTo: ['a', 'b'], reason: 'band' },
    ],
    ['closest eligible wins', [n(mem('a'), 0.87), n(mem('b'), 0.93)], { kind: 'absorb', into: 'b' }],
  ]
  it.each(cases)('%s', (_label, neighbours, expected) => {
    expect(decide(neighbours)).toEqual(expected)
  })
})

describe('decideAdmission — subject, kind and source', () => {
  it('a close neighbour about someone else is linked, never folded into', () => {
    expect(decide([n(mem('a', { aboutCharacterId: BOB }), 0.95)])).toEqual({
      kind: 'insert-linked',
      linkTo: ['a'],
      reason: 'mismatch',
    })
  })

  it('reads a self memory the same whether aboutCharacterId is null or the holder', () => {
    expect(decide([n(mem('a', { aboutCharacterId: HOLDER }), 0.87)])).toEqual({ kind: 'reinforce', into: 'a' })
    expect(decide([n(mem('a'), 0.87)], { aboutId: HOLDER })).toEqual({ kind: 'reinforce', into: 'a' })
  })

  it('folds a candidate about Bob into a row about Bob', () => {
    expect(decide([n(mem('a', { aboutCharacterId: BOB }), 0.87)], { aboutId: BOB })).toEqual({ kind: 'reinforce', into: 'a' })
  })

  it('a different kind is linked, not folded into', () => {
    expect(decide([n(mem('a', { kind: 'episodic' }), 0.95)])).toEqual({ kind: 'insert-linked', linkTo: ['a'], reason: 'mismatch' })
  })

  it('a MANUAL candidate never disappears into an AUTO row', () => {
    expect(decide([n(mem('a'), 0.97)], { source: 'MANUAL' })).toEqual({
      kind: 'insert-linked',
      linkTo: ['a'],
      reason: 'mismatch',
    })
  })

  it('a MANUAL candidate may fold into a MANUAL row or a digest', () => {
    expect(decide([n(mem('a', { source: 'MANUAL' }), 0.87)], { source: 'MANUAL' })).toEqual({ kind: 'reinforce', into: 'a' })
    expect(decide([n(mem('d', { source: 'CONSOLIDATED' }), 0.95)], { source: 'MANUAL' })).toEqual({ kind: 'absorb', into: 'd' })
  })

  it('an AUTO candidate folds into a MANUAL row', () => {
    expect(decide([n(mem('a', { source: 'MANUAL' }), 0.95)])).toEqual({ kind: 'absorb', into: 'a' })
  })

  it('skips an ineligible closest neighbour for an eligible second', () => {
    const action = decide([n(mem('bob', { aboutCharacterId: BOB }), 0.97), n(mem('self'), 0.88)])
    expect(action).toEqual({ kind: 'reinforce', into: 'self' })
  })
})

describe('decideAdmission — a stretch\'s candidate beside a turn memory (#1022)', () => {
  const FOLD = ['clock', 'from a stretch']
  const turnRow = (over: Partial<Memory> = {}) => mem('turn', { sourceMessageId: 'msg-1', ...over })
  const stretch = { keywords: FOLD }

  it('is linked, not folded in, when it would add its details to the row', () => {
    const { action, assessments } = decideAdmission({
      candidate: { ...AUTO_SELF, ...stretch },
      neighbours: [n(turnRow(), 0.87)],
      thresholds: ADMISSION_THRESHOLDS,
    })
    expect(action).toEqual({ kind: 'insert-linked', linkTo: ['turn'], reason: 'mismatch' })
    expect(assessments).toEqual([{ id: 'turn', cosine: 0.87, verdict: 'excluded', excludedBy: 'line-bound' }])
    expect(decide([n(turnRow({ tier: 'cold' }), 0.87)], stretch).kind).toBe('insert-linked')
  })

  it('is still absorbed as a near-duplicate, which adds no text', () => {
    expect(decide([n(turnRow(), 0.93)], stretch)).toEqual({ kind: 'absorb', into: 'turn' })
  })

  it('passes a turn memory over for its own kind', () => {
    const own = mem('fold', { sourceMessageId: 'msg-1', keywords: FOLD })
    expect(decide([n(turnRow(), 0.89), n(own, 0.86)], stretch)).toEqual({ kind: 'reinforce', into: 'fold' })
  })

  it.each<[string, Partial<Memory>]>([
    ['a keystone', { keystone: true }],
    ['a closed scene\'s memory', { sceneCloseId: 'close-1' }],
    ['a hand-written memory with no line', { source: 'MANUAL', sourceMessageId: null }],
    ['a memory with no line', { sourceMessageId: null }],
  ])('reinforces %s as before', (_label, over) => {
    expect(decide([n(turnRow(over), 0.87)], stretch)).toEqual({ kind: 'reinforce', into: 'turn' })
  })

  it('is linked to a hand-written memory that goes with its line, an established fact\'s', () => {
    expect(decide([n(turnRow({ source: 'MANUAL' }), 0.87)], stretch)).toEqual({ kind: 'insert-linked', linkTo: ['turn'], reason: 'mismatch' })
  })

  describe('and the other way round: a turn\'s candidate beside a stretch\'s row', () => {
    const foldRow = (over: Partial<Memory> = {}) => mem('fold', { sourceMessageId: 'msg-1', keywords: FOLD, ...over })
    const turn = { keywords: ['clock'], sourceMessageId: 'msg-1' }

    it('is linked, so the row that outlives the line never holds the turn\'s wording', () => {
      expect(decide([n(foldRow(), 0.87)], turn)).toEqual({ kind: 'insert-linked', linkTo: ['fold'], reason: 'mismatch' })
      expect(decide([n(foldRow({ tier: 'cold' }), 0.87)], turn).kind).toBe('insert-linked')
    })

    it('passes the stretch\'s row over for a turn memory further off', () => {
      expect(decide([n(foldRow(), 0.89), n(turnRow(), 0.86)], turn)).toEqual({ kind: 'reinforce', into: 'turn' })
    })

    it('is still absorbed as a near-duplicate, which leaves no text behind', () => {
      expect(decide([n(foldRow(), 0.93)], turn)).toEqual({ kind: 'absorb', into: 'fold' })
    })

    it.each<[string, Partial<AdmissionCandidateView>]>([
      ['with no line', { sourceMessageId: null }],
      ['written by hand', { source: 'MANUAL' }],
      ['of a closed scene', { sceneCloseId: 'close-1' }],
    ])('does not hold back a candidate %s', (label, over) => {
      const { assessments } = decideAdmission({
        candidate: { ...AUTO_SELF, ...turn, ...over },
        neighbours: [n(foldRow(), 0.87)],
        thresholds: ADMISSION_THRESHOLDS,
      })
      expect(assessments[0].excludedBy).toBe(label === 'written by hand' ? 'manual-over-auto' : undefined)
    })
  })

  it('leaves a turn\'s own candidate alone', () => {
    expect(decide([n(turnRow(), 0.87)], { keywords: ['clock'], sourceMessageId: 'msg-1' })).toEqual({ kind: 'reinforce', into: 'turn' })
  })
})

describe('decideAdmission — a row that goes with its line takes no words from another (#1022)', () => {
  const row = (over: Partial<Memory> = {}) =>
    mem('row', { sourceMessageId: 'msg-1', content: 'Bram will repair the clock.', ...over })
  const REPEAT = { content: 'Bram will repair the clock.' }
  const DETAIL = { content: 'Bram will repair the clock with a spring from Tamsin.' }
  const LINKED = { kind: 'insert-linked', linkTo: ['row'], reason: 'mismatch' }
  const REINFORCED = { kind: 'reinforce', into: 'row' }

  it.each<[string, number, Partial<AdmissionCandidateView>, object]>([
    ['another line with a new name is linked', 0.87, { ...DETAIL, sourceMessageId: 'msg-2' }, LINKED],
    ['another line with a new entity is linked', 0.87, { ...REPEAT, entities: ['Tamsin'], sourceMessageId: 'msg-2' }, LINKED],
    ['another line with an in-story time is linked', 0.87, { ...REPEAT, narrativeTime: 'dawn', sourceMessageId: 'msg-2' }, LINKED],
    ['another line with nothing new reinforces', 0.87, { ...REPEAT, sourceMessageId: 'msg-2' }, REINFORCED],
    ['the same line with a new name reinforces', 0.87, { ...DETAIL, sourceMessageId: 'msg-1' }, REINFORCED],
    ['another line at a near-duplicate is absorbed', 0.93, { ...DETAIL, sourceMessageId: 'msg-2' }, { kind: 'absorb', into: 'row' }],
  ])('%s', (_label, cosine, candidate, expected) => {
    expect(decide([n(row(), cosine)], candidate)).toEqual(expected)
  })

  it('passes a nearer row of another line over for one of its own', () => {
    const own = mem('own', { sourceMessageId: 'msg-2', content: 'Bram repairs clocks.' })
    expect(decide([n(row(), 0.89), n(own, 0.86)], { ...DETAIL, sourceMessageId: 'msg-2' })).toEqual({ kind: 'reinforce', into: 'own' })
  })

  it('links a cold row of another line instead of promoting it', () => {
    expect(decide([n(row({ tier: 'cold' }), 0.87)], { ...DETAIL, sourceMessageId: 'msg-2' })).toEqual(LINKED)
  })

  it.each<[string, Partial<AdmissionCandidateView>]>([
    ['an automatic episode', { kind: 'episodic', sourceMessageId: 'msg-1', keywords: ['automatic episode'] }],
    ['a closed scene\'s memory', { kind: 'episodic', sourceMessageId: 'msg-1', sceneCloseId: 'close-1' }],
    ['a candidate with no line', { kind: 'episodic', sourceMessageId: null }],
  ])('links %s to a turn\'s event even when it adds nothing', (_label, over) => {
    expect(decide([n(row({ kind: 'episodic' }), 0.87)], { ...REPEAT, ...over })).toEqual(LINKED)
  })

  it.each<[string, Partial<Memory>]>([
    ['a closed scene\'s memory', { sceneCloseId: 'close-1' }],
    ['an automatic episode', { keywords: ['automatic episode'] }],
  ])('%s counts a turn\'s event told again, and is only linked to one with a new name', (_label, over) => {
    const lasting = row({ kind: 'episodic', ...over })
    const turn = { kind: 'episodic' as const, sourceMessageId: 'msg-1' }
    expect(decide([n(lasting, 0.87)], { ...turn, ...DETAIL })).toEqual(LINKED)
    expect(decide([n(lasting, 0.87)], { ...turn, ...REPEAT })).toEqual(REINFORCED)
  })

  it('still counts a restatement on the Built-in profile\'s scale, so the book does not grow', () => {
    const { action } = decideAdmission({
      candidate: { ...AUTO_SELF, ...REPEAT, sourceMessageId: 'msg-2' },
      neighbours: [n(row(), 0.55)],
      thresholds: ADMISSION_THRESHOLDS_TFIDF,
    })
    expect(action).toEqual(REINFORCED)
  })
})

describe('decideAdmission — date guard over every close neighbour', () => {
  const SPRING = '2026-03-10T00:00:00.000Z'
  const SUMMER = '2026-07-14T00:00:00.000Z'
  const SUMMER_RETOLD = '2026-07-16T00:00:00.000Z'

  it('a different occasion at rank 1 is linked', () => {
    expect(decide([n(mem('a', { occurredAt: SPRING }), 0.96)], { occurredAt: SUMMER })).toEqual({
      kind: 'insert-linked',
      linkTo: ['a'],
      reason: 'date-guard',
    })
  })

  it('looks past a different occasion to a same-occasion row below it', () => {
    const action = decide(
      [n(mem('spring', { occurredAt: SPRING }), 0.96), n(mem('summer', { occurredAt: SUMMER_RETOLD }), 0.88)],
      { occurredAt: SUMMER },
    )
    expect(action).toEqual({ kind: 'reinforce', into: 'summer' })
  })

  it('links every distinct occasion and band row when none qualifies', () => {
    const action = decide(
      [
        n(mem('spring', { occurredAt: SPRING }), 0.96),
        n(mem('autumn', { occurredAt: '2025-10-01T00:00:00.000Z' }), 0.91),
        n(mem('band'), 0.75),
      ],
      { occurredAt: SUMMER },
    )
    expect(action).toEqual({ kind: 'insert-linked', linkTo: ['spring', 'autumn', 'band'], reason: 'date-guard' })
  })

  it('never fires without an event time on both sides', () => {
    expect(decide([n(mem('a', { occurredAt: SPRING }), 0.96)])).toEqual({ kind: 'absorb', into: 'a' })
  })
})

describe('decideAdmission — digests and the cold tier', () => {
  it('a digest reached through a superseded member absorbs by count only', () => {
    const digest = mem('digest', { source: 'CONSOLIDATED' })
    expect(decide([n(digest, 0.87, { via: 'member' })])).toEqual({ kind: 'absorb', into: 'digest', redirectedFrom: 'member' })
    expect(decide([n(digest, 0.95, { via: 'member' })])).toEqual({ kind: 'absorb', into: 'digest', redirectedFrom: 'member' })
  })

  it('a digest matched directly in the reinforce band is reinforced', () => {
    expect(decide([n(mem('digest', { source: 'CONSOLIDATED' }), 0.87)])).toEqual({ kind: 'reinforce', into: 'digest' })
  })

  it('a cold row nothing supersedes is promoted, then reinforced', () => {
    expect(decide([n(mem('cold', { tier: 'cold' }), 0.87)])).toEqual({
      kind: 'promote-and-reinforce',
      into: 'cold',
      withFootnotes: true,
    })
  })

  it('a cold near-duplicate is promoted, then absorbed', () => {
    expect(decide([n(mem('cold', { tier: 'cold' }), 0.95)])).toEqual({
      kind: 'promote-and-reinforce',
      into: 'cold',
      withFootnotes: false,
    })
  })

  it('a cold row whose digest is gone is promoted', () => {
    const cold = mem('cold', { tier: 'cold', supersededById: 'gone' })
    expect(decide([n(cold, 0.95, { danglingDigest: true })])).toMatchObject({ kind: 'promote-and-reinforce', into: 'cold' })
  })

  it('a cold row in the band is linked, not promoted', () => {
    expect(decide([n(mem('cold', { tier: 'cold' }), 0.75)])).toEqual({ kind: 'insert-linked', linkTo: ['cold'], reason: 'band' })
  })
})

describe('decideAdmission — the trace', () => {
  it('records a verdict for every neighbour, best first', () => {
    const { assessments } = decideAdmission({
      candidate: AUTO_SELF,
      neighbours: [n(mem('low'), 0.4), n(mem('bob', { aboutCharacterId: BOB }), 0.96), n(mem('band'), 0.75), n(mem('ok'), 0.88)],
      thresholds: ADMISSION_THRESHOLDS,
    })
    expect(assessments).toEqual([
      { id: 'bob', cosine: 0.96, verdict: 'excluded', excludedBy: 'subject' },
      { id: 'ok', cosine: 0.88, verdict: 'eligible' },
      { id: 'band', cosine: 0.75, verdict: 'band' },
      { id: 'low', cosine: 0.4, verdict: 'below' },
    ])
  })
})
