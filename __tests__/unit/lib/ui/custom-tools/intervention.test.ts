/**
 * How a held roll's outcome rows are worded, what an edited value becomes, and
 * how a pin is removed.
 */

import { literalFrom, summarizeWhen, unpin } from '@/lib/ui/custom-tools/intervention'
import type { When } from '@/lib/pascal/custom-tool.types'

const say = (when: unknown) => summarizeWhen(when as When)

describe('summarizeWhen', () => {
  it('calls the catch-all row "otherwise"', () => {
    expect(say(true)).toBe('otherwise')
  })

  it.each([
    [{ gt: 1 }, 'value > 1'],
    [{ gte: 2 }, 'value ≥ 2'],
    [{ eq: 0 }, 'value = 0'],
    [{ eq: false }, 'value = false'],
    [{ lt: 3 }, 'value < 3'],
    [{ lte: 4 }, 'value ≤ 4'],
    [{ eq: 'ace' }, 'value = "ace"'],
    [{ neq: true }, 'value ≠ true'],
    [{ contains: 'king' }, 'value contains "king"'],
    [{ ncontains: 'two' }, 'value doesn\'t contain "two"'],
    [{ gt: 0.123456 }, 'value > 0.1235'],
    [{ gte: { $param: 'bar' } }, 'value ≥ params.bar'],
    [{ roll: { eq: 20 } }, 'roll = 20'],
    [{ params: { stake: { gt: 5 } } }, 'params.stake > 5'],
    [{ metadata: { rank: { eq: 'duke' } } }, 'metadata.rank = "duke"'],
    [{ llm: { ok: true } }, 'consult answered'],
    [{ llm: { ok: false } }, 'consult failed'],
    [{ llm: { contains: 'yes' } }, 'answer contains "yes"'],
    [{ state: { a: 1 }, inventory: {} }, 'state, inventory tests'],
    [{ progress: 1 }, 'progress tests'],
    [{ inventoryCount: 1, inventoryAggregate: 1 }, 'inventoryCount, inventoryAggregate tests'],
    [{}, 'always'],
  ])('words %j', (when, words) => {
    expect(say(when)).toBe(words)
  })

  it('brackets several tests joined by "and"', () => {
    expect(say({ gte: 2, lt: 9 })).toBe('(value ≥ 2 and value < 9)')
  })

  it('joins alternative groups with "or"', () => {
    expect(say([{ eq: 1 }, { roll: { eq: 2 } }])).toBe('value = 1 or roll = 2')
  })
})

describe('literalFrom', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['12', 12],
    ['-1.5', -1.5],
    ['', ''],
    ['   ', '   '],
    ['12 apples', '12 apples'],
    ['Infinity', 'Infinity'],
    ['True', 'True'],
  ])('reads %j as %j', (text, value) => {
    expect(literalFrom(text)).toBe(value)
  })
})

describe('unpin', () => {
  it('drops one pin and leaves the rest, without touching the original', () => {
    const pins = { roll: 4, message: 'Fixed.' }
    expect(unpin(pins, 'roll')).toEqual({ message: 'Fixed.' })
    expect(pins).toEqual({ roll: 4, message: 'Fixed.' })
  })
})
