'use client'

/**
 * JsonSchemaForm — a tool's parameters as a form, drawn from its JSON Schema.
 *
 * Which control a property gets, whether its value will do and what is sent
 * are the form model's (`run-tool/schema-model.ts`); this file draws:
 *
 *   - a field the server sent choices for (`choices`, keyed by field path) is
 *     a `ChoiceField` — a select or a filtered list, one or several;
 *   - an enum is a select, a list of enums a checklist;
 *   - a list of plain values is a row of chips with a box to add another;
 *   - a list of objects is a stack of rows, each with its own fields;
 *   - an object with declared properties is a nested group;
 *   - only an object or list with no declared shape falls back to JSON.
 *
 * Required fields come first. An optional field left empty is simply not
 * sent — there is nothing to tick to include it; an optional yes/no is a
 * three-way choice so "leave it to the tool" stays expressible.
 *
 * @module components/chat/JsonSchemaForm
 */

import { truncateText } from '@/lib/utils/truncate-text'
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react'
import { ChoiceField } from '@/components/chat/run-tool/ChoiceField'
import {
  fieldKindOf,
  humanizeKey,
  isEmptyValue,
  isObjectValid,
  normalizeProperty,
  type NormalizedProperty,
  type ObjectSchema,
  type SchemaProperty,
} from '@/components/chat/run-tool/schema-model'
import { rowFieldPath, type ToolFieldChoice, type ToolFormChoices } from '@/lib/tools/operator-form/types'

interface JsonSchemaFormProps {
  /** The JSON Schema parameters object (type: 'object' with properties) */
  schema: ObjectSchema
  /** Current form values */
  values: Record<string, unknown>
  /** Called when any value changes */
  onChange: (values: Record<string, unknown>) => void
  /** Called when validation state changes */
  onValidChange: (isValid: boolean) => void
  /** The choices the server resolved for this tool's fields, by field path. */
  choices?: ToolFormChoices
  /** Field paths whose choices are still on their way: drawn as "gathering", not as a text box. */
  pendingChoices?: ReadonlySet<string>
  /** Plainer names for fields whose parameter name is terse (`ref` → "Object"), by field path. */
  labels?: Readonly<Record<string, string>>
}

/** Optional fields beyond this many are tucked under a disclosure when required ones lead. */
const OPTIONAL_INLINE_LIMIT = 4
const DESCRIPTION_CLAMP = 220

export default function JsonSchemaForm({ schema, values, onChange, onValidChange, choices, pendingChoices, labels }: JsonSchemaFormProps) {
  const formId = useId()
  const required = useMemo(() => new Set(schema.required || []), [schema.required])

  // What a required field must hold before anything is typed: a required
  // yes/no reads as "no", and a required list of rows starts with one row.
  useEffect(() => {
    const seeded: Record<string, unknown> = {}
    for (const key of required) {
      const prop = schema.properties[key]
      if (!prop || values[key] !== undefined) continue
      const normalized = normalizeProperty(prop)
      const kind = fieldKindOf(normalized)
      if (kind === 'boolean') seeded[key] = false
      else if (kind === 'rows' && (normalized.minItems ?? 0) > 0) seeded[key] = [{}]
    }
    if (Object.keys(seeded).length > 0) onChange({ ...values, ...seeded })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed on schema change or when a required field goes missing
  }, [schema, values])

  const valid = useMemo(() => isObjectValid(schema, values), [schema, values])
  useEffect(() => {
    onValidChange(valid)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report only when validity changes; onValidChange is an unmemoized parent callback
  }, [valid])

  const setField = (key: string, value: unknown, picked?: ToolFieldChoice): void => {
    const next = { ...values, ...(picked?.fill ?? {}) }
    if (value === undefined) delete next[key]
    else next[key] = value
    onChange(next)
  }

  const keys = Object.keys(schema.properties)
  const requiredKeys = keys.filter((k) => required.has(k))
  const optionalKeys = keys.filter((k) => !required.has(k))

  const renderField = (key: string) => (
    <Field
      key={key}
      id={`${formId}-${key}`}
      name={key}
      path={key}
      prop={schema.properties[key]}
      required={required.has(key)}
      value={values[key]}
      onChange={(value, picked) => setField(key, value, picked)}
      choices={choices}
      pending={pendingChoices}
      labels={labels}
    />
  )

  const tuckOptional = requiredKeys.length > 0 && optionalKeys.length > OPTIONAL_INLINE_LIMIT
  const optionalInUse = optionalKeys.filter((k) => !isEmptyValue(values[k])).length

  return (
    <div className="space-y-1">
      {requiredKeys.map(renderField)}
      {optionalKeys.length > 0 &&
        (tuckOptional ? (
          <details className="border-t qt-border pt-2" data-testid="optional-fields">
            <summary className="text-sm qt-text-secondary cursor-pointer select-none mb-2">
              Optional ({optionalKeys.length}){optionalInUse > 0 ? ` — ${optionalInUse} set` : ''}
            </summary>
            {optionalKeys.map(renderField)}
          </details>
        ) : (
          optionalKeys.map(renderField)
        ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// One field: its label, its description and its control.
// ---------------------------------------------------------------------------

interface FieldProps {
  id: string
  /** The parameter's own name. */
  name: string
  /** Where the field sits in the form, for looking up its choices. */
  path: string
  prop: SchemaProperty
  required: boolean
  value: unknown
  onChange: (value: unknown, picked?: ToolFieldChoice) => void
  choices?: ToolFormChoices
  /** Paths (as `choices` keys them) whose lists have not arrived yet. */
  pending?: ReadonlySet<string>
  /** Plainer field names, keyed as `choices` is. */
  labels?: Readonly<Record<string, string>>
  /** Inside a row or a group: smaller, and never tucked away. */
  nested?: boolean
}

function Field({ id, name, path, prop, required, value, onChange, choices, pending, labels, nested = false }: FieldProps) {
  const normalized = useMemo(() => normalizeProperty(prop), [prop])
  const label = labels?.[path] ?? humanizeKey(name)
  return (
    <div className={nested ? 'mb-2' : 'mb-4'} data-field={path}>
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <label htmlFor={id} className={`${nested ? 'text-xs' : 'text-sm'} font-medium qt-text`}>
          {label}
          {required && <span className="qt-text-destructive ml-0.5" aria-hidden="true">*</span>}
          {required && <span className="sr-only"> (required)</span>}
        </label>
        {label.toLowerCase() !== name.toLowerCase() && (
          <code className="qt-text-xs qt-text-secondary font-mono shrink-0" title="The parameter's own name">{name}</code>
        )}
      </div>
      {normalized.description && <Description text={normalized.description} />}
      <Control
        id={id}
        label={label}
        path={path}
        prop={normalized}
        required={required}
        value={value}
        onChange={onChange}
        choices={choices}
        pending={pending}
        labels={labels}
        nested={nested}
      />
    </div>
  )
}

/** A parameter's description; a long one (they are written for a model) is clamped until asked for. */
function Description({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > DESCRIPTION_CLAMP
  const shown = long && !open ? truncateText(text, DESCRIPTION_CLAMP, { trimEnd: true }) : text
  return (
    <p className="text-xs qt-text-secondary mb-1.5 whitespace-pre-line">
      {shown}
      {long && (
        <button type="button" className="ml-1 underline qt-text-secondary" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? 'less' : 'more'}
        </button>
      )}
    </p>
  )
}

interface ControlProps {
  id: string
  label: string
  path: string
  prop: NormalizedProperty
  required: boolean
  value: unknown
  onChange: (value: unknown, picked?: ToolFieldChoice) => void
  choices?: ToolFormChoices
  pending?: ReadonlySet<string>
  labels?: Readonly<Record<string, string>>
  nested: boolean
}

/** A `choices`-keyed record's entries for an array's rows or a group's fields, re-keyed by the inner field name. */
function innerRecord<T>(fields: readonly string[], pathOf: (field: string) => string, record?: Readonly<Record<string, T>>): Record<string, T> | undefined {
  if (!record) return undefined
  const out: Record<string, T> = {}
  for (const field of fields) {
    const found = record[pathOf(field)]
    if (found !== undefined) out[field] = found
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** The `choices` (or pending paths) of an array's rows or a group's fields, re-keyed by the inner field name. */
function innerPaths(fields: readonly string[], pathOf: (field: string) => string, pending?: ReadonlySet<string>): ReadonlySet<string> | undefined {
  if (!pending || pending.size === 0) return undefined
  const inner = fields.filter((field) => pending.has(pathOf(field)))
  return inner.length > 0 ? new Set(inner) : undefined
}

function Control({ id, label, path, prop, required, value, onChange, choices, pending, labels, nested }: ControlProps) {
  const kind = fieldKindOf(prop)
  const fieldChoices = choices?.[path]
  const isList = prop.type === 'array'

  // The list for this field is on its way: say so rather than offer a box to type in.
  if (!fieldChoices && pending?.has(path) && kind !== 'rows' && kind !== 'group') {
    return (
      <p id={id} role="status" className="qt-text-xs qt-text-secondary italic" data-testid={`choices-pending-${path}`}>
        Gathering the choices…
      </p>
    )
  }

  // The server named what this field may be: choose, do not type.
  if (fieldChoices && kind !== 'rows' && kind !== 'group') {
    // A value typed by hand arrives as text; a numeric field wants the number.
    const numeric = kind === 'number'
    const asNumber = (v: unknown): unknown => {
      if (typeof v !== 'string') return v
      const n = Number(v)
      return v.trim() !== '' && Number.isFinite(n) ? n : undefined
    }
    return (
      <ChoiceField
        id={id}
        label={label}
        choices={fieldChoices}
        multiple={isList}
        value={value}
        onChange={numeric ? (v, picked) => onChange(asNumber(v), picked) : onChange}
        clearable={!required || prop.nullable}
        compact={nested}
        maxItems={prop.maxItems}
      />
    )
  }

  switch (kind) {
    case 'enum':
      return (
        <select
          id={id}
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => {
            const picked = (prop.enum ?? []).find((opt) => String(opt) === e.target.value)
            onChange(picked)
          }}
          className={`qt-select w-full text-sm${nested ? ' qt-select-sm' : ''}`}
        >
          <option value="">{required ? 'Select...' : '— not set —'}</option>
          {(prop.enum ?? []).map((opt) => (
            <option key={String(opt)} value={String(opt)}>
              {String(opt)}
            </option>
          ))}
        </select>
      )

    case 'boolean':
      // A required yes/no is a checkbox; an optional one keeps "not set" as an answer.
      if (required) {
        return (
          <label className="flex items-center gap-2 text-sm qt-text">
            <input
              id={id}
              type="checkbox"
              checked={Boolean(value ?? false)}
              onChange={(e) => onChange(e.target.checked)}
              className="qt-checkbox"
            />
            <span>Enabled</span>
          </label>
        )
      }
      return (
        <select
          id={id}
          value={value === true ? 'true' : value === false ? 'false' : ''}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}
          className={`qt-select w-full text-sm${nested ? ' qt-select-sm' : ''}`}
        >
          <option value="">— not set —</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      )

    case 'number':
      return (
        <input
          id={id}
          type="number"
          value={value !== undefined && value !== null ? String(value) : ''}
          onChange={(e) => {
            const val = e.target.value
            if (val === '') onChange(undefined)
            else onChange(prop.type === 'integer' ? parseInt(val, 10) : parseFloat(val))
          }}
          min={prop.minimum}
          max={prop.maximum}
          step={prop.type === 'integer' ? 1 : 'any'}
          className={`qt-input w-full text-sm${nested ? ' qt-input-sm' : ''}`}
          placeholder={prop.default !== undefined ? `Default: ${String(prop.default)}` : undefined}
        />
      )

    case 'variants':
      return <VariantsField id={id} label={label} variants={prop.variants ?? []} value={value} onChange={onChange} />

    case 'enumList':
      return (
        <ChoiceField
          id={id}
          label={label}
          choices={{
            options: (normalizeProperty(prop.items ?? {}).enum ?? []).map((opt) => ({ value: opt, label: String(opt) })),
            allowCustom: false,
          }}
          multiple
          value={value}
          onChange={onChange}
          compact={nested}
          maxItems={prop.maxItems}
        />
      )

    case 'textList':
      return <TextListField id={id} label={label} prop={prop} value={value} onChange={onChange} />

    case 'rows':
      return <RowsField id={id} label={label} path={path} prop={prop} value={value} onChange={onChange} choices={choices} pending={pending} labels={labels} />

    case 'group':
      return <GroupField id={id} path={path} prop={prop} value={value} onChange={onChange} choices={choices} pending={pending} labels={labels} />

    case 'json':
      return <JsonField id={id} value={value} onChange={onChange} />

    case 'longText':
      return (
        <textarea
          id={id}
          value={value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
          rows={nested ? 2 : 3}
          maxLength={prop.maxLength}
          className="qt-input w-full text-sm"
          placeholder={prop.default !== undefined ? `Default: ${String(prop.default)}` : undefined}
        />
      )

    case 'text':
    default:
      return (
        <input
          id={id}
          type="text"
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
          maxLength={prop.maxLength}
          className={`qt-input w-full text-sm${nested ? ' qt-input-sm' : ''}`}
          placeholder={prop.default !== undefined ? `Default: ${String(prop.default)}` : undefined}
        />
      )
  }
}

// ---------------------------------------------------------------------------
// The compound controls.
// ---------------------------------------------------------------------------

/** An object or list with no declared shape: JSON, held as text until it parses. */
function JsonField({ id, value, onChange }: { id: string; value: unknown; onChange: (value: unknown) => void }) {
  const text = value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return (
    <textarea
      id={id}
      value={text}
      onChange={(e) => {
        const raw = e.target.value
        if (raw.trim() === '') {
          onChange(undefined)
          return
        }
        try {
          onChange(JSON.parse(raw))
        } catch {
          // Keep the raw text while it is being typed; the model reads a string here as "not valid yet".
          onChange(raw)
        }
      }}
      rows={4}
      className="qt-input w-full text-sm font-mono"
      placeholder="Enter valid JSON..."
    />
  )
}

/** A list of plain values: chips, and a box to add another (Enter or a comma adds it). */
function TextListField({
  id,
  label,
  prop,
  value,
  onChange,
}: {
  id: string
  label: string
  prop: NormalizedProperty
  value: unknown
  onChange: (value: unknown) => void
}) {
  const [draft, setDraft] = useState('')
  const items: unknown[] = Array.isArray(value) ? value : []
  const numeric = ['number', 'integer'].includes(String(normalizeProperty(prop.items ?? {}).type))
  const full = prop.maxItems !== undefined && items.length >= prop.maxItems

  const add = (): void => {
    const text = draft.trim()
    if (!text || full) return
    const entry: unknown = numeric ? Number(text) : text
    if (numeric && Number.isNaN(entry)) return
    if (!items.some((existing) => String(existing) === String(entry))) onChange([...items, entry])
    setDraft('')
  }
  const removeAt = (at: number): void => {
    const next = items.filter((_, i) => i !== at)
    onChange(next.length > 0 ? next : undefined)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      add()
    } else if (e.key === 'Backspace' && draft === '' && items.length > 0) {
      removeAt(items.length - 1)
    }
  }

  return (
    <div className="space-y-1.5">
      {items.length > 0 && (
        <ul className="flex flex-wrap gap-1" aria-label={`${label}: entries`}>
          {items.map((item, at) => (
            <li key={`${String(item)}-${at}`} className="qt-badge qt-badge-outline inline-flex items-center gap-1">
              <span className="break-all">{String(item)}</span>
              <button
                type="button"
                className="qt-text-secondary hover:qt-text-destructive"
                aria-label={`Remove ${String(item)}`}
                onClick={() => removeAt(at)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input
          id={id}
          type={numeric ? 'number' : 'text'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={add}
          disabled={full}
          className="qt-input qt-input-sm flex-1 text-sm"
          placeholder={full ? 'The list is full' : 'Type one and press Enter…'}
        />
        <button type="button" className="qt-button-secondary qt-button-sm" onClick={add} disabled={full || draft.trim() === ''}>
          Add
        </button>
      </div>
    </div>
  )
}

/** A list of objects: one bordered row each, with the object's own fields. */
function RowsField({
  id,
  label,
  path,
  prop,
  value,
  onChange,
  choices,
  pending,
  labels,
}: {
  id: string
  label: string
  path: string
  prop: NormalizedProperty
  value: unknown
  onChange: (value: unknown) => void
  choices?: ToolFormChoices
  pending?: ReadonlySet<string>
  labels?: Readonly<Record<string, string>>
}) {
  const rowSchema = normalizeProperty(prop.items ?? {})
  const rowRequired = new Set(rowSchema.required ?? [])
  const rows: Array<Record<string, unknown>> = Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []
  const min = prop.minItems ?? 0
  const full = prop.maxItems !== undefined && rows.length >= prop.maxItems
  // Row fields look their choices (and labels) up under `name[].field`.
  const rowFields = Object.keys(rowSchema.properties ?? {})
  const rowPath = (field: string): string => rowFieldPath(path, field)
  const rowChoices = innerRecord(rowFields, rowPath, choices)
  const rowLabels = innerRecord(rowFields, rowPath, labels)
  const rowPending = innerPaths(rowFields, rowPath, pending)

  const setRow = (at: number, key: string, fieldValue: unknown): void => {
    const next = rows.map((row, i) => {
      if (i !== at) return row
      const copy = { ...row }
      if (fieldValue === undefined) delete copy[key]
      else copy[key] = fieldValue
      return copy
    })
    onChange(next)
  }
  const removeRow = (at: number): void => {
    const next = rows.filter((_, i) => i !== at)
    onChange(next.length > 0 ? next : undefined)
  }

  return (
    <div className="space-y-2" id={id} role="group" aria-label={label}>
      {rows.map((row, at) => (
        <fieldset key={at} className="rounded border qt-border-default p-2" data-testid={`row-${path}-${at}`}>
          <legend className="px-1 qt-text-xs qt-text-secondary">
            {label} {at + 1}
          </legend>
          {Object.entries(rowSchema.properties ?? {}).map(([key, sub]) => (
            <Field
              key={key}
              id={`${id}-${at}-${key}`}
              name={key}
              path={key}
              prop={sub}
              required={rowRequired.has(key)}
              value={row[key]}
              onChange={(fieldValue) => setRow(at, key, fieldValue)}
              choices={rowChoices}
              pending={rowPending}
              labels={rowLabels}
              nested
            />
          ))}
          <div className="flex justify-end">
            <button
              type="button"
              className="qt-button-ghost qt-button-sm"
              onClick={() => removeRow(at)}
              disabled={rows.length <= min}
              aria-label={`Remove ${label} ${at + 1}`}
            >
              Remove
            </button>
          </div>
        </fieldset>
      ))}
      <button type="button" className="qt-button-secondary qt-button-sm" onClick={() => onChange([...rows, {}])} disabled={full}>
        + Add another
      </button>
    </div>
  )
}

/** An object with declared properties: its fields, set in a little from the form's own. */
function GroupField({
  id,
  path,
  prop,
  value,
  onChange,
  choices,
  pending,
  labels,
}: {
  id: string
  path: string
  prop: NormalizedProperty
  value: unknown
  onChange: (value: unknown) => void
  choices?: ToolFormChoices
  pending?: ReadonlySet<string>
  labels?: Readonly<Record<string, string>>
}) {
  const current = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>
  const required = new Set(prop.required ?? [])
  const subFields = Object.keys(prop.properties ?? {})
  const subPath = (field: string): string => `${path}.${field}`
  const subChoices = innerRecord(subFields, subPath, choices)
  const subLabels = innerRecord(subFields, subPath, labels)
  const subPending = innerPaths(subFields, subPath, pending)

  return (
    <div className="rounded border qt-border-default p-2" id={id}>
      {Object.entries(prop.properties ?? {}).map(([key, sub]) => (
        <Field
          key={key}
          id={`${id}-${key}`}
          name={key}
          path={key}
          prop={sub}
          required={required.has(key)}
          value={current[key]}
          onChange={(fieldValue) => {
            const next = { ...current }
            if (fieldValue === undefined) delete next[key]
            else next[key] = fieldValue
            onChange(Object.keys(next).length > 0 ? next : undefined)
          }}
          choices={subChoices}
          pending={subPending}
          labels={subLabels}
          nested
        />
      ))}
    </div>
  )
}

/** A field that takes one of several shapes (a number of sides, or a named kind of roll): pick the shape, then the value. */
function VariantsField({
  id,
  label,
  variants,
  value,
  onChange,
}: {
  id: string
  label: string
  variants: SchemaProperty[]
  value: unknown
  onChange: (value: unknown) => void
}) {
  const [selectedVariant, setSelectedVariant] = useState<number>(() => {
    if (value === undefined) return 0
    const at = variants.findIndex((v) => {
      if (v.enum) return v.enum.some((opt) => opt === value)
      if (v.type === 'integer' || v.type === 'number') return typeof value === 'number'
      return v.type === 'string' && typeof value === 'string'
    })
    return at >= 0 ? at : 0
  })

  const activeVariant = variants[selectedVariant] ?? variants[0]

  const variantLabel = (v: SchemaProperty, idx: number): string => {
    if (v.enum) return v.enum.join(' / ')
    if (v.type === 'integer' || v.type === 'number') return `Number${v.minimum !== undefined ? ` (${v.minimum}-${v.maximum ?? '...'})` : ''}`
    if (v.type === 'string') return 'Text'
    return `Option ${idx + 1}`
  }

  return (
    <div className="space-y-2">
      {variants.length > 1 && (
        <div className="flex gap-3 flex-wrap" role="radiogroup" aria-label={`${label}: kind of value`}>
          {variants.map((v, idx) => (
            <label key={idx} className="flex items-center gap-1.5 text-sm qt-text cursor-pointer">
              <input
                type="radio"
                name={`${id}-variant`}
                checked={selectedVariant === idx}
                onChange={() => {
                  setSelectedVariant(idx)
                  onChange(undefined) // Reset value on variant switch
                }}
                className="qt-radio"
              />
              {variantLabel(v, idx)}
            </label>
          ))}
        </div>
      )}

      {activeVariant?.enum ? (
        <select
          id={id}
          value={String(value ?? '')}
          onChange={(e) => onChange((activeVariant.enum ?? []).find((opt) => String(opt) === e.target.value))}
          className="qt-select w-full text-sm"
        >
          <option value="">Select...</option>
          {activeVariant.enum.map((opt) => (
            <option key={String(opt)} value={String(opt)}>
              {String(opt)}
            </option>
          ))}
        </select>
      ) : activeVariant?.type === 'integer' || activeVariant?.type === 'number' ? (
        <input
          id={id}
          type="number"
          value={typeof value === 'number' ? String(value) : ''}
          onChange={(e) => {
            const val = e.target.value
            if (val === '') onChange(undefined)
            else onChange(activeVariant.type === 'integer' ? parseInt(val, 10) : parseFloat(val))
          }}
          min={activeVariant.minimum}
          max={activeVariant.maximum}
          step={activeVariant.type === 'integer' ? 1 : 'any'}
          className="qt-input w-full text-sm"
        />
      ) : (
        <input
          id={id}
          type="text"
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
          className="qt-input w-full text-sm"
        />
      )}
    </div>
  )
}
