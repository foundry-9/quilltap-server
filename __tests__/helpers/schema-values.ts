/**
 * Two different valid values for each column of a table, made from its schema.
 *
 * For a suite that must hold for every repository: a row it lists by hand goes
 * out of date, and a table it forgets is a table it does not cover.
 */

import type { z } from 'zod'

/** Which of the two values to make. */
export type Variant = 0 | 1

interface Def {
  type: string
  innerType?: z.ZodType
  element?: z.ZodType
  in?: z.ZodType
  out?: z.ZodType
  shape?: Record<string, z.ZodType>
  options?: z.ZodType[]
  entries?: Record<string, string | number>
  values?: unknown[]
  valueType?: z.ZodType
  items?: z.ZodType[]
  getter?: () => z.ZodType
}

const defOf = (schema: z.ZodType) => (schema as unknown as { _zod: { def: Def } })._zod.def

/** Tried in turn until the schema takes one: a format, a length or a range is not worked out from its checks. */
const STRINGS: Record<Variant, readonly string[]> = {
  0: ['first value', '11111111-1111-4111-8111-111111111111', '2026-01-01T00:00:00.000Z', '2026-01-01', 'a'.repeat(64), '#111111', 'first', 'first-value', 'https://one.example', 'one@example.com'],
  1: ['second value', '22222222-2222-4222-8222-222222222222', '2026-02-02T00:00:00.000Z', '2026-02-02', 'b'.repeat(64), '#222222', 'second', 'second-value', 'https://two.example', 'two@example.com'],
}
const NUMBERS: Record<Variant, readonly number[]> = { 0: [1, 0.25, 8, 50, 100, 1000, 5000, 100_000, 5_000_000], 1: [2, 0.75, 9, 60, 200, 2000, 6000, 200_000, 6_000_000, 0] }

function firstTaken(schema: z.ZodType, candidates: readonly unknown[]): unknown {
  const taken = candidates.find((candidate) => schema.safeParse(candidate).success)
  if (taken === undefined) throw new Error(`No sample value fits a ${defOf(schema).type} schema; add one to schema-values.ts`)
  return taken
}

export function valueOf(schema: z.ZodType, variant: Variant): unknown {
  const def = defOf(schema)
  switch (def.type) {
    case 'string': return firstTaken(schema, STRINGS[variant])
    case 'number':
    case 'int': return firstTaken(schema, NUMBERS[variant])
    case 'boolean': return variant === 1
    case 'enum': {
      const values = Object.values(def.entries!)
      return values[Math.min(variant, values.length - 1)]
    }
    case 'literal': return def.values![0]
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'catch':
    case 'nonoptional':
    case 'readonly': return valueOf(def.innerType!, variant)
    case 'lazy': return valueOf(def.getter!(), variant)
    // A preprocess step has a transform where another pipe has its input's schema.
    case 'pipe': return valueOf(defOf(def.in!).type === 'transform' ? def.out! : def.in!, variant)
    case 'array': return [valueOf(def.element!, variant)]
    case 'tuple': return def.items!.map((item) => valueOf(item, variant))
    case 'record': return { [`key${variant}`]: valueOf(def.valueType!, variant) }
    case 'object': return Object.fromEntries(Object.entries(def.shape!).map(([key, field]) => {
      try {
        return [key, valueOf(field, variant)]
      } catch (error) {
        throw new Error(`${key}: ${(error as Error).message}`)
      }
    }))
    case 'union': return valueOf(def.options![0], variant)
    // `z.instanceof(…)`: every one in a row is an embedding.
    case 'custom': return firstTaken(schema, [new Float32Array([variant + 1, 0.5])])
    case 'unknown':
    case 'any': return { note: `variant ${variant}` }
    default: throw new Error(`schema-values.ts makes no value for a ${def.type} schema`)
  }
}

/** A whole row, with every column filled. */
export function rowOf(schema: z.ZodObject, variant: Variant): Record<string, unknown> {
  return valueOf(schema, variant) as Record<string, unknown>
}
