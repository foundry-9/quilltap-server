/**
 * Google function-declaration schema sanitizer.
 *
 * Bug 125 regression: Google's function-calling API is an OpenAPI subset that
 * refuses `additionalProperties` anywhere inside a declaration. The top-level
 * one never reaches the wire (the declaration builder forwards `properties` +
 * `required` only), but the one Zod emits on an array's `items` object — the
 * wardrobe tools' `operations` — survived the recursive sanitizer and 400'd
 * every tool-enabled turn whose slate carried them. The pin feeds the real
 * wardrobe schemas through the sanitizer and holds the strip list against them.
 *
 * #948: the keys of a `properties` map are parameter names. One named like a
 * stripped keyword (`default`, `const`) used to be dropped while `required`
 * still listed it.
 *
 * #1081: `anyOf`, `oneOf` and `allOf` say what shape a parameter takes. They
 * used to be stripped, so an optional or union parameter arrived with a
 * description and no type. Those tests run the cleaner and `toGeminiSchema`
 * together, because the second refuses some of what the first could emit.
 */
import {
  GoogleProvider,
  UNSUPPORTED_SCHEMA_FIELDS,
  sanitizePropertiesForGoogle,
  sanitizeSchemaForGoogle,
} from '@/plugins/dist/qtap-plugin-google/provider'
import { toGeminiSchema } from '@/plugins/dist/qtap-plugin-google/gemini-api'
import { inlineSchemaRefs } from '@/plugins/dist/qtap-plugin-mcp/inline-schema-refs'
import { wardrobeWearToolInputSchema } from '@/lib/tools/wardrobe-wear-tool'
import { wardrobeTakeOffToolInputSchema } from '@/lib/tools/wardrobe-take-off-tool'
import { wardrobeHistoryToolInputSchema } from '@/lib/tools/wardrobe-history-tool'
import { zodToOpenAISchema } from '@/lib/tools/zod-to-openai-schema'
import { editMemoryToolDefinition } from '@/lib/tools/edit-memory-tool'
import { themeProposeToolDefinition } from '@/lib/tools/theme-propose-tool'
import * as builtInTools from '@/lib/tools'

/** Every key that appears anywhere in a nested schema. */
function collectKeys(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const child of node) collectKeys(child, out)
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      out.add(key)
      collectKeys(value, out)
    }
  }
  return out
}

describe('sanitizeSchemaForGoogle', () => {
  it('lists additionalProperties among the fields it strips', () => {
    expect(UNSUPPORTED_SCHEMA_FIELDS).toContain('additionalProperties')
  })

  it.each([
    ['wardrobe_wear', wardrobeWearToolInputSchema],
    ['wardrobe_take_off', wardrobeTakeOffToolInputSchema],
  ])('strips the additionalProperties nested under %s operations.items', (_name, zodSchema) => {
    const parameters = zodToOpenAISchema(zodSchema) as {
      properties: { operations: { items: Record<string, unknown> } }
    }
    // The premise: the converter really does put one on the item object.
    expect(parameters.properties.operations.items).toHaveProperty('additionalProperties', false)

    // What the declaration builder forwards (provider.ts wraps `properties` only).
    const sanitized = sanitizePropertiesForGoogle(parameters.properties)

    expect(collectKeys(sanitized).has('additionalProperties')).toBe(false)
    // The rest of the item schema is intact.
    const items = sanitized.operations.items as Record<string, unknown>
    expect(items.type).toBe('OBJECT')
    expect(Object.keys(items.properties as object)).toEqual(
      Object.keys(parameters.properties.operations.items.properties as object),
    )
  })

  it('strips every listed field at any depth and leaves the rest', () => {
    const schema = {
      type: 'object',
      additionalProperties: false,
      properties: {
        list: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            default: {},
            properties: { id: { type: 'string', const: 'x', description: 'kept' } },
            required: ['id'],
          },
        },
      },
    }
    const sanitized = sanitizeSchemaForGoogle(schema)
    const keys = collectKeys(sanitized)
    for (const field of UNSUPPORTED_SCHEMA_FIELDS) expect(keys.has(field)).toBe(false)
    expect(sanitized.properties.list.items.properties.id.description).toBe('kept')
    expect(sanitized.properties.list.items.required).toEqual(['id'])
  })

  it('strips the exclusive bound Zod emits for wardrobe_history limit, which Gemini refuses', () => {
    const parameters = zodToOpenAISchema(wardrobeHistoryToolInputSchema) as {
      properties: Record<string, unknown>
    }
    // The premise: .positive() really does reach the schema as exclusiveMinimum.
    expect(collectKeys(parameters.properties).has('exclusiveMinimum')).toBe(true)

    const sanitized = sanitizePropertiesForGoogle(parameters.properties)

    const keys = collectKeys(sanitized)
    expect(keys.has('exclusiveMinimum')).toBe(false)
    expect(keys.has('exclusiveMaximum')).toBe(false)
    expect(sanitized.limit.type).toBe('INTEGER')
  })
})

describe('an MCP tool with inlined definitions (#948)', () => {
  it('keeps the shape and strips keywords Gemini has no field for', () => {
    const { properties } = inlineSchemaRefs({
      type: 'object',
      properties: { zoo: { $ref: '#/$defs/Zoo' } },
      $defs: {
        Cat: { type: 'object', properties: { kind: { const: 'cat', type: 'string' } } },
        Zoo: {
          type: 'object',
          unevaluatedProperties: false,
          properties: {
            name: { type: 'string' },
            pet: { description: 'A pet', oneOf: [{ $ref: '#/$defs/Cat' }], discriminator: { propertyName: 'kind' } },
            spot: { type: 'array', prefixItems: [{ type: 'number' }], minItems: 1 },
          },
          required: ['name'],
        },
      },
    })
    const PET = {
      type: 'OBJECT',
      description: 'A pet',
      properties: { kind: { type: 'STRING', enum: ['cat'] } },
    }
    expect(sanitizePropertiesForGoogle(properties)).toEqual({
      zoo: {
        type: 'OBJECT',
        properties: { name: { type: 'STRING' }, pet: PET, spot: { type: 'ARRAY', minItems: 1, items: { type: 'NUMBER' } } },
        required: ['name'],
      },
    })
  })
})

describe('optional and union parameters (#1081)', () => {
  type Schema = Record<string, any>

  /** The parameters as they go on the wire. */
  const wire = (properties: Schema): Schema =>
    toGeminiSchema({ type: 'OBJECT', properties: sanitizePropertiesForGoogle(properties) }).properties
  const wireOne = (schema: Schema): Schema => wire({ it: schema }).it

  const item = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
  const ITEM = { type: 'OBJECT', properties: { name: { type: 'STRING' } }, required: ['name'] }

  it('sends the shape of a nullable object, a nullable integer and a wrapped definition', () => {
    const { properties } = inlineSchemaRefs({
      type: 'object',
      properties: {
        item: { anyOf: [{ $ref: '#/$defs/Item' }, { type: 'null' }], description: 'The item' },
        limit: { anyOf: [{ type: 'integer' }, { type: 'null' }], title: 'Limit', description: 'How many', default: null },
        box: { allOf: [{ $ref: '#/$defs/Item' }], description: 'The box' },
      },
      $defs: { Item: item },
    })
    expect(wire(properties as Schema)).toEqual({
      item: { ...ITEM, nullable: true, description: 'The item' },
      limit: { type: 'INTEGER', nullable: true, title: 'Limit', description: 'How many' },
      box: { ...ITEM, description: 'The box' },
    })
  })

  it.each(['anyOf', 'oneOf'])('sends every branch of an %s of object shapes, under the description', (keyword) => {
    const crate = { type: 'object', additionalProperties: false, properties: { size: { type: 'number', default: 1 } } }
    const CRATE = { type: 'OBJECT', properties: { size: { type: 'NUMBER' } } }
    expect(wireOne({ [keyword]: [item, crate], description: 'Either' })).toEqual({
      description: 'Either',
      anyOf: [ITEM, CRATE],
    })
    expect(wireOne({ [keyword]: [item, { type: 'null' }, crate] })).toEqual({ nullable: true, anyOf: [ITEM, CRATE] })
  })

  it('moves a shape beside a union into its branches, which Gemini takes only apart', () => {
    expect(
      wireOne({
        type: 'object',
        description: 'A crate',
        properties: { id: { type: 'string' } },
        required: ['id'],
        oneOf: [
          { properties: { size: { type: 'number' } }, required: ['size'] },
          { description: 'By name', properties: { name: { type: 'string' } } },
        ],
      })
    ).toEqual({
      description: 'A crate',
      anyOf: [
        {
          type: 'OBJECT',
          properties: { id: { type: 'STRING' }, size: { type: 'NUMBER' } },
          required: ['size', 'id'],
        },
        {
          type: 'OBJECT',
          description: 'By name',
          properties: { id: { type: 'STRING' }, name: { type: 'STRING' } },
          required: ['id'],
        },
      ],
    })
  })

  it('narrows the types beside a union, and never sends a type with it', () => {
    expect(
      wireOne({ type: ['string', 'number', 'null'], anyOf: [{ type: 'integer' }, { type: 'string', minLength: 2 }] })
    ).toEqual({ nullable: true, anyOf: [{ type: 'INTEGER' }, { type: 'STRING', minLength: 2 }] })
    expect(wireOne({ type: 'object', allOf: [{ oneOf: [item, { properties: { n: { type: 'number' } } }] }] })).toEqual({
      anyOf: [ITEM, { type: 'OBJECT', properties: { n: { type: 'NUMBER' } } }],
    })
  })

  it('keeps the schema when its alternatives say nothing about the shape', () => {
    expect(wireOne({ ...item, anyOf: [{ required: ['name'] }, { required: ['other'] }] })).toEqual(ITEM)
    expect(wireOne({ type: 'string', anyOf: [] })).toEqual({ type: 'STRING' })
    expect(wireOne({ anyOf: [{ type: 'null' }], description: 'Nothing' })).toEqual({ nullable: true, description: 'Nothing' })
  })

  it('merges the parts of an allOf, the holder first', () => {
    expect(
      wireOne({
        description: 'Mine',
        required: ['a'],
        allOf: [
          {
            type: 'object',
            description: 'Theirs',
            title: 'First',
            properties: { a: { type: 'string', enum: ['x', 'y'] }, b: { type: 'string' } },
            required: ['b', 'missing'],
          },
          { allOf: [{ title: 'Second', properties: { a: { description: 'An a', enum: ['y', 'z'] } } }] },
        ],
      })
    ).toEqual({
      type: 'OBJECT',
      title: 'First',
      description: 'Mine',
      properties: { a: { type: 'STRING', description: 'An a', enum: ['y'] }, b: { type: 'STRING' } },
      required: ['a', 'b'],
    })
  })

  it('reads null in a list of types as nullable', () => {
    expect(wireOne({ type: ['string', 'null'] })).toEqual({ type: 'STRING', nullable: true })
    expect(wireOne({ type: ['string', 'integer', 'null'] })).toEqual({
      nullable: true,
      anyOf: [{ type: 'STRING' }, { type: 'INTEGER' }],
    })
  })

  // Gemini answers a 400 for the whole turn when a declaration has one of these.
  describe('values Gemini refuses', () => {
    const optional = (schema: Schema) => ({ anyOf: [schema, { type: 'null' }] })

    it.each<[string, Schema, Schema]>([
      ['integers', { type: 'integer', enum: [1, 2] }, { type: 'INTEGER' }],
      ['an integer const', { type: 'integer', const: 1 }, { type: 'INTEGER' }],
      ['untyped integers', { enum: [1, 2] }, { type: 'INTEGER' }],
      ['mixed values', { enum: [1, 'a'] }, { anyOf: [{ type: 'INTEGER' }, { type: 'STRING' }] }],
      ['an empty string', { type: 'string', enum: ['', 'a'] }, { type: 'STRING' }],
      ['strings', { type: 'string', enum: ['a', 'b'] }, { type: 'STRING', enum: ['a', 'b'] }],
    ])('sends an enum of strings only: %s', (_name, schema, expected) => {
      expect(wireOne(schema)).toEqual(expected)
      expect(wireOne(optional(schema))).toEqual({ ...expected, nullable: true })
    })

    it('reads null in an enum as nullable', () => {
      expect(wireOne({ enum: ['a', null] })).toEqual({ type: 'STRING', nullable: true, enum: ['a'] })
      expect(wireOne({ type: ['string', 'null'], enum: ['a', null] })).toEqual({
        type: 'STRING',
        nullable: true,
        enum: ['a'],
      })
      expect(wireOne({ anyOf: [{ enum: ['a', null] }, { type: 'string' }] })).toEqual({
        anyOf: [{ type: 'STRING', nullable: true, enum: ['a'] }, { type: 'STRING' }],
      })
      expect(wireOne({ anyOf: [{ type: 'string' }, { enum: [null] }] })).toEqual({ type: 'STRING', nullable: true })
    })

    it.each([
      ['string', 'uuid', false],
      ['string', 'uri', false],
      ['string', 'date-time', true],
      ['integer', 'uint32', false],
      ['integer', 'int64', true],
      ['number', 'double', true],
    ])('sends a %s of format %s with the format: %s', (type, format, kept) => {
      const expected = { type: type.toUpperCase(), ...(kept ? { format } : {}) }
      expect(wireOne({ type, format })).toEqual(expected)
      expect(wireOne(optional({ type, format }))).toEqual({ ...expected, nullable: true })
    })

    it('says what every array holds, a tuple included', () => {
      const tuple = (...prefixItems: Schema[]) => ({ type: 'array', prefixItems, minItems: 2, maxItems: 2 })
      const integer = { type: 'integer' }
      expect(wireOne(optional(tuple(integer, integer)))).toEqual({
        type: 'ARRAY',
        nullable: true,
        minItems: 2,
        maxItems: 2,
        items: { type: 'INTEGER' },
      })
      expect(wireOne(tuple(integer, { type: 'string', format: 'uuid' })).items).toEqual({
        anyOf: [{ type: 'INTEGER' }, { type: 'STRING' }],
      })
      expect(wireOne({ type: 'array', items: [integer, { type: 'boolean' }] }).items).toEqual({
        anyOf: [{ type: 'INTEGER' }, { type: 'BOOLEAN' }],
      })
      for (const untold of [{ type: 'array' }, { type: 'array', items: {} }, { type: 'array', items: true }]) {
        expect(wireOne(optional(untold))).toEqual({ type: 'ARRAY', nullable: true, items: { type: 'STRING' } })
      }
    })

    it('keeps parameters named enum, format and items', () => {
      const named = { enum: { type: 'string' }, format: { type: 'string' }, items: { type: 'string' } }
      expect(Object.keys(wireOne({ type: 'object', properties: named }).properties)).toEqual(Object.keys(named))
    })
  })

  it('does not change the schema it is given', () => {
    const schema = {
      description: 'Kept',
      type: ['object', 'null'],
      properties: { a: { const: 'x' } },
      allOf: [{ properties: { a: { type: 'string' } } }],
      anyOf: [item, { properties: { b: { type: 'string' } } }, { type: 'null' }],
    }
    const before = structuredClone(schema)
    wireOne(schema)
    expect(schema).toEqual(before)
  })

  it('sends about_character_id of edit_memory as a nullable string with its description', () => {
    const properties = editMemoryToolDefinition.function.parameters.properties as Schema
    // The premise: the converter writes a nullable parameter as an anyOf.
    expect(properties.about_character_id.anyOf).toHaveLength(2)
    expect(wire(properties).about_character_id).toMatchObject({
      type: 'STRING',
      nullable: true,
      description: properties.about_character_id.description,
    })
  })

  it('tells the operations of theme_propose apart', () => {
    const { operations } = wire(themeProposeToolDefinition.function.parameters.properties as Schema)
    const ops = operations.items.anyOf.map((branch: Schema) => branch.properties.op)
    expect(ops.length).toBeGreaterThan(5)
    for (const op of ops) expect(op).toMatchObject({ type: 'STRING', enum: [expect.any(String)] })
    expect(new Set(ops.map((op: Schema) => op.enum[0])).size).toBe(ops.length)
  })

  const definitions = Object.values(builtInTools).flatMap((value) => {
    const tool = (value as { function?: { name?: string; parameters?: { properties?: Schema } } } | null)?.function
    return tool?.name && tool.parameters ? [[tool.name, tool.parameters.properties ?? {}] as const] : []
  })

  it('has the built-in tools to check', () => {
    expect(definitions.length).toBeGreaterThan(50)
  })

  /** Parameters that take any value (`z.unknown()`), so have no type to send. */
  const ANY_VALUE = ['doc_write_file.content', 'edit_custom_tool.content', 'state.value']

  it.each(definitions)('says what every parameter of %s is', (tool, properties) => {
    const shapeless: string[] = []
    const visit = (schema: Schema, at: string): void => {
      if ((!schema.type && !schema.anyOf) || schema.type === 'NULL') shapeless.push(at)
      if (schema.items) visit(schema.items, `${at}[]`)
      for (const [index, branch] of (schema.anyOf ?? []).entries()) visit(branch, `${at}|${index}`)
      for (const [name, property] of Object.entries(schema.properties ?? {})) visit(property as Schema, `${at}.${name}`)
    }
    for (const [name, schema] of Object.entries(wire(properties))) visit(schema as Schema, `${tool}.${name}`)
    expect(shapeless).toEqual(ANY_VALUE.filter((at) => at.startsWith(`${tool}.`)))
  })
})

describe('parameters named like schema keywords (#948)', () => {
  const NAMES = ['key', 'type', 'properties', 'required', 'allOf', 'anyOf', 'oneOf', ...UNSUPPORTED_SCHEMA_FIELDS]
  /** One string parameter per name, each with a keyword Google refuses. */
  const named = () =>
    Object.fromEntries(NAMES.map((name) => [name, { type: 'string', description: `the ${name}`, default: 'x', examples: ['y'] }]))
  const cleaned = Object.fromEntries(NAMES.map((name) => [name, { type: 'STRING', description: `the ${name}` }]))

  it('keeps every parameter at the top level, and still strips the keywords inside each', () => {
    expect(sanitizePropertiesForGoogle(named())).toEqual(cleaned)
  })

  it('keeps them in nested objects and in array items', () => {
    const nested = { type: 'object', properties: named(), required: NAMES, additionalProperties: false }
    const sanitized = sanitizePropertiesForGoogle({ one: nested, many: { type: 'array', items: nested } })
    const expected = { type: 'OBJECT', properties: cleaned, required: NAMES }
    expect(sanitized).toEqual({ one: expected, many: { type: 'ARRAY', items: expected } })
  })

  describe('in the request', () => {
    const realFetch = global.fetch
    afterEach(() => {
      global.fetch = realFetch
    })

    it.each(['send', 'stream'] as const)('a %s declares every parameter it requires', async (mode) => {
      const bodies: string[] = []
      global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(String(init?.body))
        // Enough to end the call; only the request is under test.
        return new Response('{"error":{"code":400,"message":"stop here"}}', {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      }) as unknown as typeof fetch

      const required = ['key', 'default', 'const', 'not']
      const properties = Object.fromEntries(required.map((name) => [name, { type: 'string', default: 'x' }]))
      const params = {
        model: 'gemini-2.0-flash',
        messages: [{ role: 'user' as const, content: 'Set the lamp.' }],
        tools: [{ name: 'set_lamp', description: 'Set the lamp', parameters: { type: 'object', properties, required } }],
      }
      const provider = new GoogleProvider()
      const run = async () => {
        if (mode === 'send') await provider.sendMessage(params, 'test-key')
        else for await (const _chunk of provider.streamMessage(params, 'test-key')) void _chunk
      }
      await expect(run()).rejects.toThrow()

      const { parameters } = JSON.parse(bodies[0]).tools[0].functionDeclarations[0]
      expect(parameters.required).toEqual(required)
      expect(parameters.properties).toEqual(Object.fromEntries(required.map((name) => [name, { type: 'STRING' }])))
    })
  })
})
