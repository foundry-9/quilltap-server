/**
 * A custom tool's parameter form: what it starts with, what it sends, and how
 * a declared bound is worded.
 */

import {
  boundsHint,
  coerceParamValues,
  initialParamValues,
  type CustomToolParameterSpec,
} from '@/lib/ui/custom-tools/params-form'

const spec = (fields: Partial<CustomToolParameterSpec>) => fields as CustomToolParameterSpec

const parameters = {
  bonus: spec({ type: 'number', default: 1.5 }),
  count: spec({ type: 'integer', default: 2 }),
  word: spec({ type: 'string', default: 'open' }),
  loud: spec({ type: 'boolean', default: true }),
}

describe('initialParamValues', () => {
  it('seeds text from the defaults and keeps a boolean a boolean', () => {
    expect(initialParamValues(parameters)).toEqual({ bonus: '1.5', count: '2', word: 'open', loud: true })
  })
})

describe('coerceParamValues', () => {
  it('returns each value to its declared type', () => {
    expect(coerceParamValues(parameters, { bonus: '-2.25', count: '7.9', word: '', loud: false })).toEqual({
      bonus: -2.25,
      count: 7,
      word: '',
      loud: false,
    })
  })

  it('falls back to the default for a blank, unreadable or missing value', () => {
    expect(coerceParamValues(parameters, { bonus: '', count: 'many' })).toEqual({
      bonus: 1.5,
      count: 2,
      word: 'open',
      loud: false,
    })
  })
})

describe('boundsHint', () => {
  it.each([
    [{ type: 'number', min: -5, max: 5 }, '-5–5'],
    [{ type: 'integer', min: 0 }, '0 or more'],
    [{ type: 'number', max: 0 }, '0 or less'],
    [{ type: 'number' }, null],
    [{ type: 'string', min: 1, max: 2 }, null],
    [{ type: 'boolean', min: 1 }, null],
  ])('words %p', (param, hint) => {
    expect(boundsHint(spec(param as Partial<CustomToolParameterSpec>))).toBe(hint)
  })
})
