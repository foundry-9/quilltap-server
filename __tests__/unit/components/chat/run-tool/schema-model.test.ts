/**
 * The Run Tool form's model: which control a schema property gets, when a
 * value will do, and what a run sends.
 */

import {
  buildArguments,
  fieldKindOf,
  humanizeKey,
  isFieldValid,
  isObjectValid,
  normalizeProperty,
  schemaDefaults,
} from '@/components/chat/run-tool/schema-model'

const kind = (prop: Parameters<typeof normalizeProperty>[0]) => fieldKindOf(normalizeProperty(prop))

describe('normalizeProperty', () => {
  it('folds a null variant into `nullable` and unwraps the one that remains', () => {
    const prop = normalizeProperty({ anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }], description: 'An id, or null.' })
    expect(prop.nullable).toBe(true)
    expect(prop.type).toBe('string')
    expect(prop.description).toBe('An id, or null.')
    expect(prop.variants).toBeUndefined()
  })

  it('keeps several non-null variants as variants', () => {
    const prop = normalizeProperty({ anyOf: [{ type: 'integer' }, { type: 'string', enum: ['flip_coin'] }] })
    expect(prop.variants).toHaveLength(2)
    expect(fieldKindOf(prop)).toBe('variants')
  })
})

describe('fieldKindOf', () => {
  it('reads the common shapes', () => {
    expect(kind({ type: 'string', enum: ['a', 'b'] })).toBe('enum')
    expect(kind({ type: 'boolean' })).toBe('boolean')
    expect(kind({ type: 'integer' })).toBe('number')
    expect(kind({ type: 'string' })).toBe('text')
    expect(kind({ type: 'string', description: 'The message content to send.' })).toBe('longText')
    expect(kind({ type: 'array', items: { type: 'string' } })).toBe('textList')
    expect(kind({ type: 'array', items: { type: 'string', enum: ['x'] } })).toBe('enumList')
    expect(kind({ type: 'array', items: { type: 'object', properties: { a: { type: 'string' } } } })).toBe('rows')
    expect(kind({ type: 'object', properties: { a: { type: 'string' } } })).toBe('group')
    // No declared shape: JSON is all that is left.
    expect(kind({ type: 'object' })).toBe('json')
    expect(kind({ type: 'array' })).toBe('json')
  })
})

describe('humanizeKey', () => {
  it('reads snake and camel case as words', () => {
    expect(humanizeKey('in_reply_to')).toBe('In reply to')
    expect(humanizeKey('negativePrompt')).toBe('Negative prompt')
    expect(humanizeKey('ref')).toBe('Ref')
  })
})

describe('validity', () => {
  it('an empty optional value always does; an empty required one does not', () => {
    expect(isFieldValid({ type: 'string' }, undefined, false)).toBe(true)
    expect(isFieldValid({ type: 'string' }, '', true)).toBe(false)
    expect(isFieldValid({ type: 'string' }, 'x', true)).toBe(true)
  })

  it('a required nullable field may be left empty', () => {
    expect(isFieldValid({ anyOf: [{ type: 'string' }, { type: 'null' }] }, undefined, true)).toBe(true)
  })

  it('a required list needs its minimum, and none when it has no minimum', () => {
    expect(isFieldValid({ type: 'array', items: { type: 'string' } }, undefined, true)).toBe(true)
    expect(isFieldValid({ type: 'array', items: { type: 'string' }, minItems: 1 }, undefined, true)).toBe(false)
    expect(isFieldValid({ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 }, ['a', 'b', 'c'], true)).toBe(false)
  })

  it('a row nothing was entered in does not count towards the minimum', () => {
    const rows = { type: 'array', minItems: 1, items: { type: 'object', properties: { item_id: { type: 'string' } } } }
    expect(isFieldValid(rows, [{}], true)).toBe(false)
    expect(isFieldValid(rows, [{ item_id: '' }], true)).toBe(false)
    expect(isFieldValid(rows, [{ item_id: 'abc' }], true)).toBe(true)
  })

  it('checks a row against its own required fields', () => {
    const rows = {
      type: 'array',
      items: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'] },
    }
    expect(isFieldValid(rows, [{ b: 'only b' }], true)).toBe(false)
    expect(isFieldValid(rows, [{ a: 'has a' }], true)).toBe(true)
  })

  it('holds a number to its bounds, and JSON text to parsing', () => {
    expect(isFieldValid({ type: 'integer', minimum: 2, maximum: 10 }, 1, true)).toBe(false)
    expect(isFieldValid({ type: 'integer', minimum: 2, maximum: 10 }, 6, true)).toBe(true)
    expect(isFieldValid({ type: 'object' }, '{', true)).toBe(false)
    expect(isFieldValid({ type: 'object' }, { a: 1 }, true)).toBe(true)
  })

  it('isObjectValid walks every property', () => {
    const schema = { type: 'object', properties: { ref: { type: 'string' }, to: { type: 'string' } }, required: ['ref', 'to'] }
    expect(isObjectValid(schema, { ref: 'lantern' })).toBe(false)
    expect(isObjectValid(schema, { ref: 'lantern', to: 'Marcus' })).toBe(true)
  })
})

describe('buildArguments', () => {
  const schema = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      about: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      keywords: { type: 'array', items: { type: 'string' } },
      note: { type: 'string' },
      flag: { type: 'boolean' },
      operations: { type: 'array', items: { type: 'object', properties: { item_id: { type: 'string' }, slot: { type: 'string' } } } },
      metadata: { type: 'object' },
    },
    required: ['id', 'about', 'keywords', 'flag'],
  }

  it('leaves empty optional fields out and sends what a required field accepts empty', () => {
    expect(buildArguments(schema, { id: 'm1', note: '' })).toEqual({ id: 'm1', about: null, keywords: [], flag: false })
  })

  it('prunes empty rows and empty fields inside rows', () => {
    const args = buildArguments(schema, {
      id: 'm1',
      flag: true,
      operations: [{ item_id: 'a', slot: '' }, {}, { item_id: '' }],
    })
    expect(args.operations).toEqual([{ item_id: 'a' }])
  })

  it('keeps an explicit null inside a JSON field', () => {
    expect(buildArguments(schema, { id: 'm1', flag: false, metadata: { gone: null } }).metadata).toEqual({ gone: null })
  })

  it('passes a value the schema does not declare straight through', () => {
    expect(buildArguments({ type: 'object', properties: {} }, { query: 'x', blank: '' })).toEqual({ query: 'x' })
  })
})

describe('schemaDefaults', () => {
  it('collects the declared defaults', () => {
    expect(
      schemaDefaults({ type: 'object', properties: { limit: { type: 'integer', default: 10 }, q: { type: 'string' } } }),
    ).toEqual({ limit: 10 })
  })
})
