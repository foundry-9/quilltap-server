/**
 * What the Workbench's form makes of what is typed: names held to the
 * identifier grammar, new and retyped parameters, the sentence for a range
 * roll, and which fields the hold dialog shows.
 */

import {
  INSTANCE_RESEARCH_WARNING,
  RESEARCH_OPTIONS,
  coerceIdentifier,
  describeRollRange,
  isToolFieldShown,
  newDraftParameter,
  parameterOfType,
  withToolFieldShown,
} from '@/lib/ui/custom-tools/builder'
import { rangeRollSpan, transformSpan } from '@/lib/pascal/roll-span'
import { defaultRollRange, newDraft, type DraftParameter, type DraftRollRange, type NumberOrParamValue } from '@/lib/pascal/tool-draft'

describe('coerceIdentifier', () => {
  it.each([
    ['Roll The Dice!', 'rollthedice'],
    ['9_-Luck-9_x', 'luck-9_x'],
    ['_', ''],
  ])('makes %j into %j', (typed, name) => {
    expect(coerceIdentifier(typed)).toBe(name)
  })

  it('stops at 64 characters', () => {
    expect(coerceIdentifier('a'.repeat(80))).toHaveLength(64)
  })
})

describe('research choices', () => {
  it('offers none, the chat and the instance, and warns of the last', () => {
    expect(RESEARCH_OPTIONS.map((o) => o.value)).toEqual(['none', 'chat', 'instance'])
    expect(INSTANCE_RESEARCH_WARNING).toContain('concealed documents included')
  })
})

describe('parameters', () => {
  it('starts a new one as a number at 0, each with its own id', () => {
    const first = newDraftParameter()
    expect(first).toMatchObject({ name: '', type: 'number', defaultValue: '0', description: '', min: '', max: '' })
    expect(newDraftParameter().id).not.toBe(first.id)
  })

  const param = (defaultValue: DraftParameter['defaultValue']): DraftParameter => ({
    ...newDraftParameter(),
    defaultValue,
    min: '1',
    max: '9',
  })

  it('keeps the bounds between numeric types', () => {
    expect(parameterOfType(param('4'), 'integer')).toEqual({ type: 'integer', defaultValue: '4' })
  })

  it('re-seats the default and drops the bounds for text and yes/no', () => {
    expect(parameterOfType(param('4'), 'string')).toEqual({ type: 'string', defaultValue: '4', min: '', max: '' })
    expect(parameterOfType(param('4'), 'boolean')).toEqual({ type: 'boolean', defaultValue: false, min: '', max: '' })
  })

  it('starts a numeric type at 0 when what it held is no number', () => {
    expect(parameterOfType(param(false), 'number').defaultValue).toBe('0')
    expect(parameterOfType(param('brass'), 'integer').defaultValue).toBe('0')
    expect(parameterOfType(param('brass'), 'string').defaultValue).toBe('brass')
  })

  it('leaves a drawn default’s fallback behind', () => {
    expect(parameterOfType(param({ $state: 'hp', fallback: 7 }), 'number').defaultValue).toBe('7')
    expect(parameterOfType(param({ $inventory: 'a.metadata.b', fallback: 'x' }), 'string').defaultValue).toBe('x')
  })
})

describe('describeRollRange', () => {
  const literal = (text: string): NumberOrParamValue => ({ kind: 'literal', text })
  const range = (over: Partial<Record<'min' | 'max' | 'multiplier' | 'offset', string>> = {}, round = false): DraftRollRange => ({
    ...defaultRollRange(),
    ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, literal(v)])),
    round,
  })

  it('says the plain draw and its bounds', () => {
    expect(describeRollRange(range())).toBe('Draws uniformly in [0, 1). Values land in [0, 1).')
    expect(describeRollRange(range({ min: ' 2 ', max: '8' }))).toBe('Draws uniformly in [2, 8). Values land in [2, 8).')
  })

  it('takes a blank figure for its default', () => {
    expect(describeRollRange(range({ min: '  ', max: ' ', multiplier: ' ', offset: ' ' }))).toBe(
      'Draws uniformly in [0, 1). Values land in [0, 1).',
    )
  })

  it('says each step and works the bounds through them', () => {
    expect(describeRollRange(range({ min: '1', max: '3', multiplier: '10', offset: '5' }))).toBe(
      'Draws uniformly in [1, 3), then ×10, then +5. Values land in [15, 35).',
    )
  })

  it('takes a negative offset away', () => {
    expect(describeRollRange(range({ max: '6', offset: '-2' }))).toBe('Draws uniformly in [0, 6), then −2. Values land in [-2, 4).')
  })

  it('puts the open end on the low side under a negative multiplier (#867)', () => {
    expect(describeRollRange(range({ min: '1', max: '3', multiplier: '-1' }))).toContain('Values land in (-3, -1].')
    expect(describeRollRange(range({ multiplier: '-10' }))).toContain('Values land in (-10, 0].')
  })

  it('closes both ends of a rounded roll, whose top can be reached (#867)', () => {
    expect(describeRollRange(range({ max: '3' }, true))).toBe('Draws uniformly in [0, 3), then rounds. Values land in [0, 3].')
    expect(describeRollRange(range({ min: '0.4', max: '2.6' }, true))).toBe(
      'Draws uniformly in [0.4, 2.6), then rounds. Values land in [0, 3].',
    )
    // A top the draw cannot round up to stays out: [0, 2.5) rounds to 0..2.
    expect(describeRollRange(range({ max: '2.5' }, true))).toContain('Values land in [0, 2].')
  })

  it('says the one value of a roll whose ends meet, or whose multiplier is 0', () => {
    expect(describeRollRange(range({ min: '4', max: '4' }))).toContain('Values land in [4, 4].')
    expect(describeRollRange(range({ max: '6', multiplier: '0', offset: '2' }))).toContain('Values land in [2, 2].')
  })

  it('gives no bounds when the low bound is above the high one, which the runner refuses', () => {
    expect(describeRollRange(range({ min: '5', max: '2' }))).toBe('Draws uniformly in [5, 2).')
  })

  // The sentence and the runner share `transformSpan`; this holds the bounds
  // and their brackets to what the runner reports for the same roll.
  it.each([
    ['a rounded roll', { min: '0', max: '3' }, true],
    ['a negative multiplier', { min: '0', max: '1', multiplier: '-10' }, false],
    ['both together', { min: '0.2', max: '2.7', multiplier: '-3', offset: '1' }, true],
    ['neither', { min: '1', max: '3', multiplier: '10', offset: '5' }, false],
  ] as const)('prints the runner’s span for %s (#867)', (_name, over, round) => {
    const n = (key: 'min' | 'max' | 'multiplier' | 'offset', fallback: number) =>
      (over as Partial<Record<string, string>>)[key] !== undefined ? Number((over as Record<string, string>)[key]) : fallback
    const span = transformSpan(rangeRollSpan(n('min', 0), n('max', 1)), n('multiplier', 1), n('offset', 0), round)
    const printed = /Values land in ([[(])(-?[\d.]+), (-?[\d.]+)([\])])\.$/.exec(describeRollRange(range(over, round)))
    expect(printed).not.toBeNull()
    expect(printed![1]).toBe(span.minExclusive ? '(' : '[')
    expect(Number(printed![2])).toBe(span.min + 0)
    expect(Number(printed![3])).toBe(span.max + 0)
    expect(printed![4]).toBe(span.maxExclusive ? ')' : ']')
  })

  it('gives no bounds for a figure it cannot read', () => {
    expect(describeRollRange(range({ max: 'lots' }))).toBe('Draws uniformly in [0, lots).')
  })

  it('names what a drawn figure comes from, with no bounds', () => {
    const drawn: DraftRollRange = {
      min: { kind: 'param', name: 'low' },
      max: { kind: 'state', path: 'hp', fallback: '1' },
      multiplier: { kind: 'inventory', path: 'die.metadata.x', fallback: '1' },
      offset: literal(''),
      round: false,
    }
    expect(describeRollRange(drawn)).toBe('Draws uniformly in [“low”, state:hp), then ×inventory:die.metadata.x.')
  })
})

describe('the hold dialog’s fields', () => {
  it('shows a field until told to hide it, and forgets the flag when shown', () => {
    const draft = newDraft()
    expect(isToolFieldShown(draft, 'roll')).toBe(true)
    const hidden = withToolFieldShown(draft, 'roll', false)
    expect(isToolFieldShown(hidden, 'roll')).toBe(false)
    expect(hidden.intervention.fields).toEqual({ roll: false })
    expect(draft.intervention.fields).toEqual({})
    const shown = withToolFieldShown(hidden, 'roll', true)
    expect(shown.intervention.fields).toEqual({})
    expect(hidden.intervention.fields).toEqual({ roll: false })
  })
})
