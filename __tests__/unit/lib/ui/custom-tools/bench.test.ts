/**
 * The Workbench's proving bench without its markup: the oracle it sends, the
 * mock inventory it sends and refuses, the parameter form, what a draft reads,
 * the gate, and how a dry run is worded.
 */

import {
  FILE_STORE_LABEL,
  RESEARCH_REACH_LABEL,
  auditOracleInput,
  benchGateOf,
  benchParameterSpecs,
  describeBenchGesture,
  describeBenchInventoryGesture,
  draftReadsState,
  draftTestsInventory,
  draftTestsMetadata,
  gestureVerb,
  mockInventoryProblem,
  mockRowsOf,
  parseJsonObject,
  parseMockMetadata,
  previewOracleInput,
  stateToken,
  type MockInventoryDraftRow,
} from '@/lib/ui/custom-tools/bench'
import { newDraft, type DraftCondition, type DraftGateCondition, type ToolDraft } from '@/lib/pascal/tool-draft'

describe('the oracle', () => {
  const scripted = { mode: 'scripted' as const, answer: 'Yes.' }
  const blank = { mode: 'scripted' as const, answer: '  ' }

  it('is not sent for a tool with no consult', () => {
    expect(previewOracleInput(false, scripted)).toBeUndefined()
    expect(auditOracleInput(false, scripted)).toBeUndefined()
  })

  it('sends the scripted answer, else silence', () => {
    for (const oracle of [previewOracleInput, auditOracleInput]) {
      expect(oracle(true, scripted)).toEqual({ output: 'Yes.' })
      expect(oracle(true, blank)).toEqual({ fail: true })
      expect(oracle(true, { mode: 'fail' })).toEqual({ fail: true })
    }
  })

  it('consults for real on a single roll only, never in the audit', () => {
    expect(previewOracleInput(true, { mode: 'live' })).toEqual({ live: true })
    expect(auditOracleInput(true, { mode: 'live' })).toEqual({ fail: true })
  })
})

describe('parseJsonObject', () => {
  it('reads one object, and says why not otherwise', () => {
    expect(parseJsonObject('{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    expect(parseJsonObject('{a')).toEqual({ ok: false, reason: 'invalid' })
    for (const text of ['[1]', 'null', '3', '"x"']) {
      expect(parseJsonObject(text)).toEqual({ ok: false, reason: 'not-object' })
    }
  })
})

describe('mock inventory', () => {
  const row = (over: Partial<MockInventoryDraftRow> = {}): MockInventoryDraftRow => ({
    id: 1,
    ref: 'resonator',
    state: 'equipped',
    count: '',
    metadata: '',
    ...over,
  })

  it('reads metadata of numbers, text, yes/no and lists of them', () => {
    expect(parseMockMetadata('  ')).toEqual({ ok: true })
    const metadata = { v: 2, name: 'x', on: false, list: [1, 'a', true] }
    expect(parseMockMetadata(JSON.stringify(metadata))).toEqual({ ok: true, metadata })
  })

  it.each([
    ['{', 'is not valid JSON'],
    ['[1]', 'must be a JSON object'],
    ['{"v":{"a":1}}', '"v" must be a number, text, true/false, or a list of them'],
    ['{"v":null}', '"v" must be a number, text, true/false, or a list of them'],
    ['{"v":[[1]]}', '"v" must be a number, text, true/false, or a list of them'],
    ['{"v":1e999}', '"v" must be a number, text, true/false, or a list of them'],
  ])('refuses %s', (text, reason) => {
    expect(parseMockMetadata(text)).toEqual({ ok: false, reason })
  })

  it('sends rows with a reference, trimmed, with what was filled in', () => {
    expect(
      mockRowsOf([
        row({ ref: '  resonator ', count: '3', metadata: '{"v":1}' }),
        row({ ref: '   ' }),
        row({ ref: 'lamp', state: 'carried', count: '0' }),
      ]),
    ).toStrictEqual([
      { ref: 'resonator', state: 'equipped', count: 3, metadata: { v: 1 } },
      { ref: 'lamp', state: 'carried', count: 0 },
    ])
  })

  it.each(['', '  ', '-1', '1.5', 'two'])('leaves a count of %j to the default', (count) => {
    expect(mockRowsOf([row({ count })])[0]).not.toHaveProperty('count')
  })

  it('leaves unreadable metadata out', () => {
    expect(mockRowsOf([row({ metadata: '{' })])[0]).not.toHaveProperty('metadata')
  })

  it('names the first row whose metadata will not parse', () => {
    expect(mockInventoryProblem([row()])).toBeNull()
    expect(mockInventoryProblem([row(), row({ ref: ' lamp ', metadata: '{' }), row({ metadata: '[]' })])).toBe(
      'lamp: metadata is not valid JSON',
    )
    expect(mockInventoryProblem([row({ ref: '  ', metadata: '[]' })])).toBe('A mock object: metadata must be a JSON object')
  })
})

describe('benchParameterSpecs', () => {
  it('reads the declared parameters, dropping what the form cannot type', () => {
    const specs = benchParameterSpecs({
      parameters: {
        dc: { type: 'number', default: 12, min: 1 },
        half: { type: 'number', default: NaN },
        name: { type: 'string', default: 'x' },
        hp: { type: 'number', default: { $state: 'hp', fallback: 1 } },
        edge: { type: 'number', default: { $inventory: 'sword.metadata.edge', fallback: 1 } },
      },
    })
    expect(specs).toEqual({
      dc: { type: 'number', default: 12, min: 1 },
      half: { type: 'number', default: 0 },
      name: { type: 'string', default: 'x' },
    })
  })

  it('is empty for a definition with none', () => {
    expect(benchParameterSpecs({})).toEqual({})
  })
})

const condition = (subject: DraftCondition['subject'], operand: DraftCondition['operand'] = { kind: 'number', text: '1' }) =>
  ({ id: 'c', subject, comparator: 'eq', operand }) as DraftCondition

function draftWith(change: (draft: ToolDraft) => void): ToolDraft {
  const draft = newDraft()
  change(draft)
  return draft
}

const gateTest = (subject: DraftGateCondition['subject']): DraftGateCondition => ({
  id: 'g',
  subject,
  key: 'rank',
  comparator: 'eq',
  operand: { kind: 'number', text: '2' },
})

describe('what a draft reads', () => {
  it('reads nothing when new', () => {
    const draft = newDraft()
    expect([draftTestsMetadata(draft), draftTestsInventory(draft), draftReadsState(draft)]).toEqual([false, false, false])
  })

  it('knows a metadata test', () => {
    const draft = draftWith((d) => d.outcomes[0].conditions.push(condition({ kind: 'metadata', key: 'hp' })))
    expect(draftTestsMetadata(draft)).toBe(true)
    expect(draftTestsInventory(draft)).toBe(false)
  })

  it.each(['inventory', 'inventoryCount', 'inventoryAggregate'] as const)('knows an %s test, outcome or gate', (kind) => {
    expect(draftTestsInventory(draftWith((d) => d.outcomes[0].conditions.push(condition({ kind, key: 'k' }))))).toBe(true)
    expect(draftTestsInventory(draftWith((d) => d.gateConditions.push(gateTest(kind))))).toBe(true)
  })

  it('does not take a metadata gate for an inventory one', () => {
    expect(draftTestsInventory(draftWith((d) => d.gateConditions.push(gateTest('metadata'))))).toBe(false)
  })

  it('knows state read by a condition, a roll bound, a default or a message', () => {
    const state = { kind: 'state' as const, path: 'hp', fallback: 1 }
    expect(draftReadsState(draftWith((d) => d.outcomes[0].conditions.push(condition({ kind: 'value' }, state))))).toBe(true)
    for (const field of ['min', 'max', 'multiplier', 'offset'] as const) {
      const draft = draftWith((d) => {
        d.rollRange[field] = { kind: 'state', path: 'hp', fallback: '1' }
      })
      expect(draftReadsState(draft)).toBe(true)
      expect(draftReadsState({ ...draft, rollForm: 'dice' })).toBe(false)
    }
    const byDefault = draftWith((d) =>
      d.parameters.push({
        id: 'p',
        name: 'n',
        type: 'number',
        defaultValue: { $state: 'hp', fallback: 1 },
        description: '',
        min: '',
        max: '',
      }),
    )
    expect(draftReadsState(byDefault)).toBe(true)
    expect(draftReadsState(draftWith((d) => (d.outcomes[1].message = 'HP {{state.hp}}')))).toBe(true)
  })
})

describe('benchGateOf', () => {
  const gate = { metadata: { rank: { eq: 2 } } }

  it('is nothing while ungated or half-typed', () => {
    expect(benchGateOf({ gateMode: 'none', gateConditions: [gateTest('metadata')] })).toBeNull()
    expect(benchGateOf({ gateMode: 'available', gateConditions: [] })).toBeNull()
  })

  it('takes the shape of its mode', () => {
    expect(benchGateOf({ gateMode: 'available', gateConditions: [gateTest('metadata')] })).toEqual({ availableWhen: gate })
    expect(benchGateOf({ gateMode: 'withheld', gateConditions: [gateTest('metadata')] })).toEqual({ withheldWhen: gate })
  })
})

describe('the words of a dry run', () => {
  it('maps outcome states to alert tones', () => {
    expect(['success', 'partial', 'failure', 'info', undefined].map(stateToken)).toEqual([
      'success',
      'warning',
      'error',
      'info',
      'info',
    ])
  })

  it('names each research reach and filing store', () => {
    expect(RESEARCH_REACH_LABEL.chat).toContain('chat')
    expect(RESEARCH_REACH_LABEL.instance).toContain('instance')
    expect(FILE_STORE_LABEL.general).toBe('Quilltap General')
  })

  it('words an inventory gesture', () => {
    expect(describeBenchInventoryGesture({ action: 'equip', items: ['Excalibur', 'ring'] })).toBe('equip “Excalibur”, “ring”')
    expect(describeBenchInventoryGesture({ action: 'pick_up', items: ['bow'], equip: false })).toBe(
      'pick up “bow” (unequipped)',
    )
    expect(describeBenchInventoryGesture({ action: 'pick_up', items: ['bow'], equip: true })).toBe('pick up “bow”')
    expect(describeBenchInventoryGesture({ action: 'pick_up', items: ['bow'] })).toBe('pick up “bow”')
    expect(describeBenchInventoryGesture({ action: 'unequip', items: ['bow'], equip: false })).toBe('unequip “bow”')
  })

  it('words a wardrobe gesture', () => {
    expect(describeBenchGesture({ action: 'wear', items: ['coat', 'hat'] })).toBe('wear “coat”, “hat”')
    expect(describeBenchGesture({ action: 'wear', items: ['coat'], mode: 'wear', slot: 'top' })).toBe('wear “coat”')
    expect(describeBenchGesture({ action: 'wear', items: ['coat'], mode: 'add_to_slot', slot: 'top' })).toBe(
      'wear “coat” (add to slot top)',
    )
    expect(describeBenchGesture({ action: 'wear', items: ['coat'], mode: 'add_to_slot' })).toBe('wear “coat” (add to slot)')
    expect(describeBenchGesture({ action: 'take_off', items: ['coat'], slot: 'top' })).toBe('take off “coat” from top')
    expect(describeBenchGesture({ action: 'take_off', items: ['coat'] })).toBe('take off “coat”')
    expect(describeBenchGesture({ action: 'clear_slot', items: [], slot: 'top' })).toBe('clear top')
    expect(describeBenchGesture({ action: 'clear_slot', items: [] })).toBe('clear a slot')
    expect(gestureVerb({ action: 'clear_slot', items: [] })).toEqual({ verb: 'clear', suffix: '' })
  })
})
