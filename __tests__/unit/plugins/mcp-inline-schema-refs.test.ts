/**
 * An MCP tool's schema references are inlined (#948).
 *
 * Only `properties` and `required` of a tool's schema reach a provider, so a
 * `$ref` into the schema's `$defs` would arrive pointing at nothing.
 */

import { inlineSchemaRefs, MAX_INLINED_NODES } from '@/plugins/dist/qtap-plugin-mcp/inline-schema-refs'

type Json = Record<string, any>

const inline = (schema: Json) => inlineSchemaRefs({ type: 'object', ...schema }) as { properties: Json } & ReturnType<typeof inlineSchemaRefs>

const countNodes = (node: unknown): number =>
  typeof node === 'object' && node !== null ? 1 + Object.values(node).reduce((sum: number, child) => sum + countNodes(child), 0) : 0

const ITEM = { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] }

describe('inlineSchemaRefs', () => {
  it.each(['$defs', 'definitions'])('replaces a reference into %s', (keyword) => {
    const result = inline({
      properties: { item: { $ref: `#/${keyword}/Item` }, items: { type: 'array', items: { $ref: `#/${keyword}/Item` } } },
      required: ['item'],
      [keyword]: { Item: ITEM },
    })
    expect(result).toEqual({
      properties: { item: ITEM, items: { type: 'array', items: ITEM } },
      required: ['item'],
      inlined: 2,
      cut: 0,
      unresolved: 0,
    })
  })

  it('follows references inside definitions, unions and maps', () => {
    const { properties } = inline({
      properties: {
        order: { anyOf: [{ $ref: '#/$defs/Order' }, { type: 'null' }] },
        stock: { type: 'object', additionalProperties: { $ref: '#/$defs/Item' } },
      },
      $defs: { Order: { type: 'object', properties: { line: { $ref: '#/$defs/Item' } } }, Item: ITEM },
    })
    expect(properties).toEqual({
      order: { anyOf: [{ type: 'object', properties: { line: ITEM } }, { type: 'null' }] },
      stock: { type: 'object', additionalProperties: ITEM },
    })
  })

  it('lays the keywords beside a reference over its target', () => {
    const { properties } = inline({
      properties: {
        size: { $ref: '#/$defs/Size', description: 'How big', default: 'small' },
        more: { $ref: '#/$defs/Item', properties: { count: { type: 'integer' } }, required: ['count'] },
      },
      $defs: { Size: { type: 'string', enum: ['small', 'large'], description: 'A size' }, Item: ITEM },
    })
    expect(properties.size).toEqual({ type: 'string', enum: ['small', 'large'], description: 'How big', default: 'small' })
    expect(properties.more).toEqual({
      type: 'object',
      properties: { sku: { type: 'string' }, count: { type: 'integer' } },
      required: ['sku', 'count'],
    })
  })

  it('reads escaped pointers and pointers into other parts of the schema', () => {
    const { properties } = inline({
      properties: {
        a: { $ref: '#/$defs/shop~1Item~0v1' },
        b: { $ref: '#/$defs/Page%5BItem%5D' },
        c: { $ref: '#/properties/d/items' },
        d: { type: 'array', items: { type: 'integer' } },
      },
      $defs: { 'shop/Item~v1': { type: 'string' }, 'Page[Item]': { type: 'boolean' } },
    })
    expect(properties).toMatchObject({ a: { type: 'string' }, b: { type: 'boolean' }, c: { type: 'integer' } })
  })

  it('ends a recursive reference, whether through a definition, the root or a sibling path', () => {
    const { properties, cut } = inline({
      properties: {
        tree: { $ref: '#/$defs/Node' },
        self: { $ref: '#' },
        path: { type: 'object', properties: { next: { $ref: '#/properties/path' } } },
        loop: { $ref: '#/$defs/A' },
        list: { $ref: '#/$defs/List' },
        value: { $ref: '#/$defs/Value' },
      },
      $defs: {
        Node: { type: 'object', properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/$defs/Node' } } } },
        A: { $ref: '#/$defs/B' },
        B: { $ref: '#/$defs/A' },
        List: { type: 'array', items: { $ref: '#/$defs/List' } },
        Value: { anyOf: [{ type: 'string' }, { type: 'array', items: { $ref: '#/$defs/Value' } }] },
      },
    })
    expect(properties.tree.properties.name).toEqual({ type: 'string' })
    expect(properties.tree.properties.children.items).toEqual({ type: 'object', description: 'A nested Node value' })
    expect(properties.self).toMatchObject({ type: 'object' })
    expect(properties.path.properties.next).toMatchObject({ type: 'object' })
    expect(properties.loop).toMatchObject({ type: 'object' })
    expect(properties.list.items).toMatchObject({ type: 'array', items: {} })
    // A recursive union is not claimed to be an object.
    expect(properties.value.anyOf[1].items).toEqual({ description: 'A nested Value value' })
    expect(cut).toBe(6)
    expect(JSON.stringify(properties)).not.toContain('$ref')
  })

  it('drops a reference it cannot follow and keeps what is written beside it', () => {
    const { properties, unresolved } = inline({
      properties: {
        missing: { $ref: '#/$defs/Nowhere', description: 'Gone' },
        inherited: { $ref: '#/$defs/constructor' },
        external: { $ref: 'https://schemas.example.com/item.json' },
        malformed: { $ref: '#/%E0%A4%A' },
        typed: { $ref: '#/$defs/Nowhere', type: 'string' },
      },
      $defs: {},
    })
    expect(properties).toEqual({
      missing: { type: 'object', description: 'Gone' },
      inherited: { type: 'object' },
      external: { type: 'object' },
      malformed: { type: 'object' },
      typed: { type: 'string' },
    })
    expect(unresolved).toBe(5)
  })

  it('stops definitions that double at every level from growing without end', () => {
    const $defs: Json = { L0: { type: 'string' } }
    for (let level = 1; level <= 40; level++) {
      const below = { $ref: `#/$defs/L${level - 1}` }
      $defs[`L${level}`] = { type: 'object', properties: { left: below, right: below } }
    }
    const { properties, cut } = inline({ properties: { top: { $ref: '#/$defs/L40' } }, $defs })
    expect(cut).toBeGreaterThan(0)
    expect(countNodes(properties)).toBeLessThan(MAX_INLINED_NODES * 3)
    expect(JSON.stringify(properties)).not.toContain('$ref')
  })

  it('does not call a typeless constant an object when the limit cuts it', () => {
    const wide = Object.fromEntries(Array.from({ length: MAX_INLINED_NODES + 50 }, (_, i) => [`p${i}`, { type: 'string' }]))
    const { properties, cut } = inline({
      properties: { big: { $ref: '#/$defs/Big' }, kind: { $ref: '#/$defs/Kind' }, item: { $ref: '#/$defs/Item' } },
      $defs: { Big: { type: 'object', properties: wide }, Kind: { const: 'lamp' }, Item: ITEM },
    })
    expect(cut).toBe(2)
    expect(properties.kind).toEqual({ description: 'A nested Kind value' })
    expect(properties.item).toEqual({ type: 'object', description: 'A nested Item value' })
  })

  it('never cuts what a server wrote out in full', () => {
    const wide = Object.fromEntries(Array.from({ length: MAX_INLINED_NODES + 50 }, (_, i) => [`p${i}`, { type: 'string' }]))
    expect(inline({ properties: wide }).properties).toEqual(wide)
  })

  it('keeps parameters named like keywords, and data that looks like a reference', () => {
    const properties = {
      $ref: { type: 'string' },
      $defs: { type: 'string' },
      definitions: { type: 'object', properties: { $ref: { type: 'string' } } },
      pointer: { type: 'object', default: { $ref: '#/$defs/Item' } },
    }
    expect(inline({ properties, $defs: { Item: ITEM } }).properties).toEqual(properties)
  })

  it('drops nested definitions and a discriminator mapping into them', () => {
    const { properties } = inline({
      properties: {
        pet: {
          $defs: { Unused: ITEM },
          oneOf: [{ $ref: '#/$defs/Item' }],
          discriminator: { propertyName: 'kind', mapping: { item: '#/$defs/Item' } },
        },
      },
      $defs: { Item: ITEM },
    })
    expect(properties.pet).toEqual({ oneOf: [ITEM], discriminator: { propertyName: 'kind' } })
  })

  it('reads an input that is itself a reference', () => {
    expect(inline({ $ref: '#/$defs/Item', $defs: { Item: ITEM } })).toMatchObject({
      properties: ITEM.properties,
      required: ['sku'],
    })
  })

  it('gives empty parameters for a schema without any, and never changes its input', () => {
    expect(inline({})).toMatchObject({ properties: {}, required: [] })
    const schema = { properties: { item: { $ref: '#/$defs/Item' } }, $defs: { Item: ITEM } }
    const before = structuredClone(schema)
    const { properties } = inline(schema)
    properties.item.properties.sku.type = 'changed'
    expect(schema).toEqual(before)
  })
})
