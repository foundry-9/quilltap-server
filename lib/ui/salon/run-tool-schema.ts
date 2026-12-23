/**
 * The Run Tool form's model — what a JSON Schema property is to the form
 * (which control draws it), whether a value satisfies it, and what is sent.
 * Pure functions; both UIs' forms draw from them and nothing else decides
 * these rules.
 *
 * The subset of JSON Schema understood is what `zodToOpenAISchema` emits for
 * the built-in tools and what plugin tools commonly declare: scalars, enums,
 * `anyOf` / `oneOf` variants (a `null` variant makes a field nullable),
 * arrays of scalars, arrays of objects, and objects with or without declared
 * properties.
 *
 * @module lib/ui/salon/run-tool-schema
 */

export interface SchemaProperty {
  type?: string | string[]
  description?: string
  enum?: (string | number)[]
  default?: unknown
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
  oneOf?: SchemaProperty[]
  anyOf?: SchemaProperty[]
  items?: SchemaProperty
  properties?: Record<string, SchemaProperty>
  required?: string[]
}

export interface ObjectSchema {
  type?: string | string[]
  properties: Record<string, SchemaProperty>
  required?: string[]
}

/** Which control a property is drawn with. */
export type FieldKind =
  | 'enum'
  | 'boolean'
  | 'number'
  | 'variants'
  | 'enumList'
  | 'textList'
  | 'rows'
  | 'group'
  | 'json'
  | 'longText'
  | 'text'

/** A property with its `null` variant folded away and a lone variant unwrapped. */
export interface NormalizedProperty extends SchemaProperty {
  /** The schema accepts `null` (sent in place of an empty required value). */
  nullable: boolean
  /** The non-null variants, when more than one remains. */
  variants?: SchemaProperty[]
}

function typeOf(prop: SchemaProperty): string | undefined {
  if (Array.isArray(prop.type)) return prop.type.find((t) => t !== 'null')
  return prop.type
}

/** Fold a `null` variant into `nullable` and unwrap a single remaining variant. */
export function normalizeProperty(prop: SchemaProperty): NormalizedProperty {
  const declared = prop.oneOf ?? prop.anyOf
  const nullableType = Array.isArray(prop.type) && prop.type.includes('null')
  if (!declared || declared.length === 0) {
    return { ...prop, type: typeOf(prop), nullable: nullableType }
  }
  const variants = declared.filter((v) => v.type !== 'null')
  const nullable = nullableType || variants.length < declared.length
  const { oneOf: _oneOf, anyOf: _anyOf, ...rest } = prop
  if (variants.length === 1) {
    // The outer description and default are the field's own; the variant supplies the shape.
    return { ...variants[0], ...rest, type: typeOf(variants[0]), nullable }
  }
  return { ...rest, type: typeOf(prop), nullable, variants }
}

const LONG_TEXT_HINT = /\b(description|content|contents|body|message|letter|prompt|text to insert)\b/i

/** The control a (normalized) property is drawn with. */
export function fieldKindOf(prop: NormalizedProperty): FieldKind {
  if (prop.variants && prop.variants.length > 1) return 'variants'
  if (prop.enum && prop.enum.length > 0) return 'enum'
  const type = typeOf(prop)
  if (type === 'boolean') return 'boolean'
  if (type === 'number' || type === 'integer') return 'number'
  if (type === 'array') {
    const items = prop.items ? normalizeProperty(prop.items) : null
    if (!items) return 'json'
    if (items.enum && items.enum.length > 0) return 'enumList'
    const itemType = typeOf(items)
    if (itemType === 'string' || itemType === 'number' || itemType === 'integer') return 'textList'
    if (itemType === 'object' && items.properties && Object.keys(items.properties).length > 0) return 'rows'
    return 'json'
  }
  if (type === 'object') {
    return prop.properties && Object.keys(prop.properties).length > 0 ? 'group' : 'json'
  }
  if (type === 'string') {
    if ((prop.maxLength ?? 0) > 500) return 'longText'
    return prop.description && LONG_TEXT_HINT.test(prop.description.slice(0, 80)) ? 'longText' : 'text'
  }
  // No declared type: anything goes. A string is the common case (a file's contents).
  return 'longText'
}

/** `in_reply_to` / `negativePrompt` → "In reply to" / "Negative prompt". */
export function humanizeKey(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase()
  if (!words) return key
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** Nothing has been entered. `false` and `0` are values. */
export function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length === 0
  return false
}

/** Whether one value satisfies its property. An empty optional value always does. */
export function isFieldValid(prop: SchemaProperty, value: unknown, required: boolean): boolean {
  const normalized = normalizeProperty(prop)
  const kind = fieldKindOf(normalized)

  if (kind === 'boolean') return true
  if (isEmptyValue(value)) {
    if (!required) return true
    if (normalized.nullable) return true
    // A required list that may be empty (no `minItems`) is satisfied by none.
    if (typeOf(normalized) === 'array') return (normalized.minItems ?? 0) === 0
    return false
  }

  if (kind === 'number') {
    const num = Number(value)
    if (Number.isNaN(num)) return false
    if (normalized.minimum !== undefined && num < normalized.minimum) return false
    if (normalized.maximum !== undefined && num > normalized.maximum) return false
    return true
  }
  if (kind === 'json') {
    // The textarea keeps the raw text while it does not parse.
    return typeof value !== 'string'
  }
  if (Array.isArray(value)) {
    // A row nothing was entered in is not sent, so it does not count.
    const entries = kind === 'rows' ? value.filter((row) => !isEmptyValue(pruneEmpty(row))) : value
    if (entries.length < (normalized.minItems ?? 0)) return false
    if (normalized.maxItems !== undefined && entries.length > normalized.maxItems) return false
    if (kind === 'rows' && normalized.items) {
      const rowSchema = normalizeProperty(normalized.items)
      return entries.every((row) => isObjectValid(rowSchema as ObjectSchema, (row ?? {}) as Record<string, unknown>))
    }
    return true
  }
  if (kind === 'group') {
    return isObjectValid(normalized as ObjectSchema, value as Record<string, unknown>)
  }
  return true
}

/** Whether every property of an object schema is satisfied. */
export function isObjectValid(schema: ObjectSchema, values: Record<string, unknown>): boolean {
  const required = new Set(schema.required ?? [])
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (!isFieldValid(prop, values[key], required.has(key))) return false
  }
  return true
}

/** A value with every empty part left out; `undefined` when nothing remains. */
function pruneEmpty(value: unknown): unknown {
  if (value === undefined || value === null || value === '') return undefined
  if (Array.isArray(value)) {
    // An empty row (an object with nothing left in it) goes with the other empties.
    return value.map(pruneEmpty).filter((v) => v !== undefined && !(typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      const kept = pruneEmpty(inner)
      if (kept !== undefined && !(Array.isArray(kept) && kept.length === 0)) out[key] = kept
    }
    return out
  }
  return value
}

/**
 * The arguments a run sends: every empty field left out, except what the
 * schema requires and accepts empty — a required nullable field goes as
 * `null`, a required list with no minimum as `[]`.
 */
export function buildArguments(schema: ObjectSchema, values: Record<string, unknown>): Record<string, unknown> {
  const required = new Set(schema.required ?? [])
  const out: Record<string, unknown> = {}
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    const normalized = normalizeProperty(prop)
    const kind = fieldKindOf(normalized)
    // A JSON field keeps what was entered: an explicit `null` inside it is a value.
    const kept = kind === 'json' && typeof values[key] === 'object' && values[key] !== null ? values[key] : pruneEmpty(values[key])
    const empty = kept === undefined || isEmptyValue(kept)
    if (!empty) {
      out[key] = kept
      continue
    }
    if (!required.has(key)) continue
    if (typeOf(normalized) === 'array' && (normalized.minItems ?? 0) === 0) out[key] = []
    else if (normalized.nullable) out[key] = null
    else if (kind === 'boolean') out[key] = false
  }
  // A value under a key the schema does not declare is passed through as it is.
  for (const [key, value] of Object.entries(values)) {
    if (key in (schema.properties ?? {})) continue
    const kept = pruneEmpty(value)
    if (kept !== undefined) out[key] = kept
  }
  return out
}

/** The schema's own defaults, keyed by property — what a fresh form starts from. */
export function schemaDefaults(schema: ObjectSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (prop.default !== undefined) out[key] = prop.default
  }
  return out
}

/** A `choices`-keyed record's entries for an array's rows or a group's fields, re-keyed by the inner field name. */
export function innerRecord<T>(fields: readonly string[], pathOf: (field: string) => string, record?: Readonly<Record<string, T>>): Record<string, T> | undefined {
  if (!record) return undefined
  const out: Record<string, T> = {}
  for (const field of fields) {
    const found = record[pathOf(field)]
    if (found !== undefined) out[field] = found
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** The `choices` (or pending paths) of an array's rows or a group's fields, re-keyed by the inner field name. */
export function innerPaths(fields: readonly string[], pathOf: (field: string) => string, pending?: ReadonlySet<string>): ReadonlySet<string> | undefined {
  if (!pending || pending.size === 0) return undefined
  const inner = fields.filter((field) => pending.has(pathOf(field)))
  return inner.length > 0 ? new Set(inner) : undefined
}
