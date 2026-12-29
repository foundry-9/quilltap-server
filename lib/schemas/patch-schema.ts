/**
 * `patchSchemaOf` — the write-side shape of a settings or record schema.
 *
 * Zod 4's `.partial()` makes every key optional but keeps each field's
 * `.default()` / `.prefault()`, so parsing `{ watermark: 200 }` against
 * `Schema.partial()` hands back every other field at its default. Merged over
 * the stored value, that patch silently resets everything the caller did not
 * send (bug 244). A patch schema must leave an omitted key omitted: this one
 * strips the defaults first, then makes each key optional. Bounds, enums and
 * nullability are kept.
 *
 * `patchSchemaOf` goes one level deep: an object inside keeps its own defaults
 * and is meant to be replaced whole. `nestedPatchSchemaOf` treats every object
 * inside the same way as the outer one, and `layPatchOver` lays such a patch
 * over the stored value.
 *
 * @module schemas/patch-schema
 */

import { z } from 'zod'

type WrapperDef = { type: string; innerType?: z.ZodType }

/**
 * The schema with every `.default()` / `.prefault()` removed, including one
 * sitting under an `.optional()` or `.nullable()` (`z.number().default(256)
 * .optional()` still hands back 256 for an absent key in Zod 4). The optional
 * and nullable wrappers themselves are kept.
 */
function withoutDefault(schema: z.ZodType): z.ZodType {
  const def = (schema as unknown as { _zod: { def: WrapperDef } })._zod.def
  if (!def.innerType) return schema
  switch (def.type) {
    case 'default':
    case 'prefault':
      return withoutDefault(def.innerType)
    case 'optional':
      return withoutDefault(def.innerType).optional()
    case 'nullable':
      return withoutDefault(def.innerType).nullable()
    default:
      return schema
  }
}

/**
 * Any subset of the fields of `T`, inside nested objects too. A map's type
 * cannot be told from an object's here, so it reads as a subset as well; the
 * schema requires its entries whole.
 */
export type NestedPatch<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: NestedPatch<T[K]> } : T

type PatchShape<S extends z.ZodRawShape> = { [K in keyof S]: z.ZodOptional<z.ZodType<z.output<S[K]>, z.input<S[K]>>> }

/**
 * Every key optional and no key defaulted: what the caller sent, and nothing
 * else. Unknown keys are stripped, as with the source object.
 */
export function patchSchemaOf<S extends z.ZodRawShape>(schema: z.ZodObject<S>): z.ZodObject<PatchShape<S>> {
  const shape: Record<string, z.ZodType> = {}
  for (const [key, field] of Object.entries(schema.shape)) {
    shape[key] = withoutDefault(field as z.ZodType).optional()
  }
  return z.object(shape) as unknown as z.ZodObject<PatchShape<S>>
}

/** The object schema under a field's default, optional and nullable wrappers, or null. A map is not one. */
function objectUnder(field: z.ZodType): z.ZodObject<z.ZodRawShape> | null {
  let schema = field
  for (;;) {
    const def = (schema as unknown as { _zod: { def: WrapperDef } })._zod.def
    if (def.type === 'object') return schema as unknown as z.ZodObject<z.ZodRawShape>
    if (!def.innerType || !['default', 'prefault', 'optional', 'nullable'].includes(def.type)) return null
    schema = def.innerType
  }
}

/** `schema`, with the object under its optional and nullable wrappers made a nested patch. */
function withNestedPatch(schema: z.ZodType): z.ZodType {
  const def = (schema as unknown as { _zod: { def: WrapperDef } })._zod.def
  if (def.type === 'object') return nestedPatchSchemaOf(schema as unknown as z.ZodObject<z.ZodRawShape>)
  if (def.type === 'optional' && def.innerType) return withNestedPatch(def.innerType).optional()
  if (def.type === 'nullable' && def.innerType) return withNestedPatch(def.innerType).nullable()
  return schema
}

type NestedPatchShape<S extends z.ZodRawShape> = { [K in keyof S]: z.ZodOptional<z.ZodType<NestedPatch<z.output<S[K]>>>> }

/**
 * {@link patchSchemaOf} at every depth: the fields the caller sent, inside
 * nested objects too, and nothing else. A list or a map is one value and is
 * sent whole. Lay the result over what is stored with {@link layPatchOver}.
 */
export function nestedPatchSchemaOf<S extends z.ZodRawShape>(schema: z.ZodObject<S>): z.ZodObject<NestedPatchShape<S>> {
  const shape: Record<string, z.ZodType> = {}
  for (const [key, field] of Object.entries(schema.shape)) {
    shape[key] = withNestedPatch(withoutDefault(field as z.ZodType)).optional()
  }
  return z.object(shape) as unknown as z.ZodObject<NestedPatchShape<S>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * `current` with the fields of a {@link nestedPatchSchemaOf} patch laid over
 * it. Where `schema` has an object, its fields are laid one by one; a list, a
 * map and a plain value replace what was there. A field that is `undefined`
 * was not sent. The result is not validated: the writer does that.
 */
export function layPatchOver<T extends object>(schema: z.ZodObject<z.ZodRawShape>, current: T, patch: NestedPatch<T>): T {
  const next = { ...current } as Record<string, unknown>
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) continue
    const inner = schema.shape[key] ? objectUnder(schema.shape[key] as z.ZodType) : null
    const held = next[key]
    next[key] = inner && isRecord(held) && isRecord(value) ? layPatchOver(inner, held, value) : value
  }
  return next as T
}
