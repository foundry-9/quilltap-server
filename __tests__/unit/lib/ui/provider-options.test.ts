/**
 * What the provider-options panel decides: which fields are drawn, what each
 * shows, and a multi-enum's choices.
 */

import type { ProviderOptionField } from '@quilltap/plugin-sdk'
import { fieldValue, multiEnumChoices, shouldRenderField, toInputString } from '@/lib/ui/provider-options'

const field = (over: Partial<ProviderOptionField> = {}) =>
  ({ key: 'k', label: 'K', type: 'string', ...over }) as ProviderOptionField

describe('shouldRenderField', () => {
  const gated = field({ showIf: { field: 'on', equals: true } })
  const forOne = field({ appliesToModels: ['alpha-1'] })

  it('draws a field with no conditions', () => {
    expect(shouldRenderField(field(), {}, 'beta')).toBe(true)
  })

  it('follows its sibling field', () => {
    expect(shouldRenderField(gated, { on: true }, undefined)).toBe(true)
    expect(shouldRenderField(gated, { on: false }, undefined)).toBe(false)
    expect(shouldRenderField(gated, {}, undefined)).toBe(false)
  })

  it('withholds a field from a model it does not name, whatever the sibling says', () => {
    expect(shouldRenderField(forOne, {}, 'alpha-1')).toBe(true)
    expect(shouldRenderField(forOne, {}, 'beta')).toBe(false)
    expect(shouldRenderField({ ...forOne, showIf: gated.showIf }, { on: true }, 'beta')).toBe(false)
  })
})

describe('fieldValue', () => {
  it('shows the stored value, a false or empty one included', () => {
    expect(fieldValue(field({ default: 'd' }), { k: '' })).toBe('')
    expect(fieldValue(field({ type: 'boolean', default: true }), { k: false })).toBe(false)
  })

  it('shows the default for an unset field', () => {
    expect(fieldValue(field({ type: 'enum', default: 'd' }), {})).toBe('d')
  })

  it('leaves an unset number blank, so the default stays a placeholder', () => {
    expect(fieldValue(field({ type: 'number', default: 300 }), {})).toBeUndefined()
    expect(fieldValue(field({ type: 'number', default: 300 }), { k: 5 })).toBe(5)
  })
})

describe('toInputString', () => {
  it('writes numbers and strings, and nothing for the rest', () => {
    expect(toInputString(0)).toBe('0')
    expect(toInputString('a')).toBe('a')
    expect(toInputString(undefined)).toBe('')
    expect(toInputString(true)).toBe('')
  })
})

describe('multiEnumChoices', () => {
  it('offers the fetched models but the one in use, fifty at most', () => {
    const fetched = Array.from({ length: 60 }, (_, i) => `m${i}`)
    const choices = multiEnumChoices(field({ multiEnumSource: 'fetchedModels' }), fetched, 'm0')
    expect(choices).toHaveLength(50)
    expect(choices[0]).toEqual({ value: 'm1', label: 'm1' })
    expect(choices[49].value).toBe('m50')
  })

  it('offers the schema’s own list otherwise', () => {
    const own = field({ enumValues: [{ value: 'a', label: 'Apple' }] })
    expect(multiEnumChoices(own, ['m1'], undefined)).toEqual([{ value: 'a', label: 'Apple' }])
  })

  it('offers nothing when there is no list', () => {
    expect(multiEnumChoices(field(), ['m1'], undefined)).toEqual([])
  })
})
