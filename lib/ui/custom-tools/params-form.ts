/**
 * The parameter form of a custom tool, without its markup (5.0 port): what it
 * starts with, what it sends, and how a declared bound is worded.
 *
 * @module lib/ui/custom-tools/params-form
 */

import type { CustomToolParameter } from '@/lib/pascal/custom-tool.types'

/**
 * A single declared parameter of a custom-tool definition, as a form can
 * render it: the schema's own shape, with the `default` already resolved to a
 * literal — a `$state` default is the server's to resolve, never the form's.
 */
export type CustomToolParameterSpec = Omit<CustomToolParameter, 'default'> & {
  default: number | string | boolean
}

/** Form values are held loosely (text inputs yield strings) and coerced on use. */
export type ParameterFormValues = Record<string, string | boolean>

/** Seed a form from the declared defaults. */
export function initialParamValues(
  parameters: Record<string, CustomToolParameterSpec>,
): ParameterFormValues {
  const values: ParameterFormValues = {}
  for (const [name, param] of Object.entries(parameters)) {
    values[name] = param.type === 'boolean' ? Boolean(param.default) : String(param.default)
  }
  return values
}

/**
 * Coerce the form's loose values back to the declared types. Blank or
 * unparseable numbers fall back to the declared default rather than sending
 * NaN — the server validates properly; this only keeps the payload well-typed.
 */
export function coerceParamValues(
  parameters: Record<string, CustomToolParameterSpec>,
  values: ParameterFormValues,
): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {}
  for (const [name, param] of Object.entries(parameters)) {
    const raw = values[name]
    if (param.type === 'boolean') {
      out[name] = Boolean(raw)
      continue
    }
    if (param.type === 'string') {
      out[name] = typeof raw === 'string' ? raw : String(param.default)
      continue
    }
    const parsed = param.type === 'integer'
      ? parseInt(String(raw), 10)
      : parseFloat(String(raw))
    out[name] = Number.isFinite(parsed) ? parsed : Number(param.default)
  }
  return out
}

/** Describe a numeric parameter's declared bounds, or nothing when it has none. */
export function boundsHint(param: CustomToolParameterSpec): string | null {
  if (param.type === 'string' || param.type === 'boolean') return null
  if (param.min !== undefined && param.max !== undefined) return `${param.min}–${param.max}`
  if (param.min !== undefined) return `${param.min} or more`
  if (param.max !== undefined) return `${param.max} or less`
  return null
}
