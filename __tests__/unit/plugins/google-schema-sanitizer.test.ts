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
 */
import {
  GoogleProvider,
  UNSUPPORTED_SCHEMA_FIELDS,
  sanitizePropertiesForGoogle,
  sanitizeSchemaForGoogle,
} from '@/plugins/dist/qtap-plugin-google/provider'
import { inlineSchemaRefs } from '@/plugins/dist/qtap-plugin-mcp/inline-schema-refs'
import { wardrobeWearToolInputSchema } from '@/lib/tools/wardrobe-wear-tool'
import { wardrobeTakeOffToolInputSchema } from '@/lib/tools/wardrobe-take-off-tool'
import { wardrobeHistoryToolInputSchema } from '@/lib/tools/wardrobe-history-tool'
import { zodToOpenAISchema } from '@/lib/tools/zod-to-openai-schema'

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
    expect(sanitizePropertiesForGoogle(properties)).toEqual({
      zoo: {
        type: 'OBJECT',
        properties: { name: { type: 'STRING' }, pet: { description: 'A pet' }, spot: { type: 'ARRAY', minItems: 1 } },
        required: ['name'],
      },
    })
  })
})

describe('parameters named like schema keywords (#948)', () => {
  const NAMES = ['key', 'type', 'properties', ...UNSUPPORTED_SCHEMA_FIELDS]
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
