/**
 * What the provider-options panel decides about a schema's fields: which are
 * drawn for a model, what value each shows, and a multi-enum's choices. Pure,
 * for both UIs' panels.
 *
 * @module lib/ui/provider-options
 */

import type { ProviderOptionField } from '@quilltap/plugin-sdk'
import { fieldAppliesToModel } from '@/lib/plugins/model-matchers'

/** Whether the model takes the field and its `showIf` sibling allows it. */
export function shouldRenderField(
  field: ProviderOptionField,
  parameters: Record<string, unknown>,
  modelName: string | undefined
): boolean {
  // Model gating first: a field this model has no use for is not offered at
  // all, whatever its sibling fields say. `appliesToModels` is advisory in the
  // sense that a field without it renders everywhere — but once a plugin has
  // named the models, an unnamed one is a deliberate no.
  if (!fieldAppliesToModel(field.appliesToModels, modelName)) return false
  if (!field.showIf) return true
  return parameters[field.showIf.field] === field.showIf.equals
}

/** The value a field's control shows: the stored one, else the default (a number's is a placeholder). */
export function fieldValue(field: ProviderOptionField, parameters: Record<string, unknown>): unknown {
  const stored = parameters[field.key]
  if (stored !== undefined) return stored
  // A number field renders its default as a PLACEHOLDER rather than a value, so
  // an unset option reads as unset — otherwise "absent" and "explicitly the
  // default" look identical and *"leave blank for the default"* is a state the
  // user can never see themselves reach (Bug 72). Every other control needs the
  // fallback as a real value: `EnumField` relies on it to preselect.
  if (field.type === 'number') return undefined
  return field.default
}

/** A stored value (or a schema default) as the string an `<input>` displays. */
export function toInputString(value: unknown): string {
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return value
  return ''
}

/** The choices of a multi-enum: the provider's fetched models, or the schema's own list. */
export function multiEnumChoices(
  field: ProviderOptionField,
  fetchedModels: string[],
  modelName: string | undefined,
): { value: string; label: string }[] {
  if (field.multiEnumSource === 'fetchedModels') {
    return fetchedModels
      .filter((m) => m !== modelName)
      .slice(0, 50)
      .map((m) => ({ value: m, label: m }))
  }
  return (field.enumValues ?? []).map((option) => ({
    value: option.value,
    label: option.label,
  }))
}
