/**
 * How Auto-Configure's figures are listed: each field's name, their order and
 * the wording of a value. Pure.
 *
 * @module lib/ui/profiles/auto-configure-sources
 */

import { getModelCapability } from '@/lib/llm/model-capability'
import type { AutoConfigureField, AutoConfigureKeptSetting, AutoConfigureResult } from '@/lib/services/auto-configure.types'

export const FIELD_LABELS: Record<AutoConfigureField, string> = {
  maxContext: 'Context window',
  maxTokens: 'Max output',
  temperature: 'Temperature',
  topP: 'Top P',
  isDangerousCompatible: 'Uncensored',
  modelClass: 'Model class',
  capability: 'Capability',
  supportsTools: 'Native tool calling',
  supportsImages: 'Image input',
}

export const FIELD_ORDER: AutoConfigureField[] = [
  'maxContext',
  'maxTokens',
  'supportsTools',
  'supportsImages',
  'modelClass',
  'capability',
  'temperature',
  'topP',
  'isDangerousCompatible',
]

export function formatValue(field: AutoConfigureField, result: AutoConfigureResult): string {
  const value = result[field]
  if (value === null) return 'unknown'
  if (field === 'capability') return getModelCapability(String(value))?.label ?? String(value)
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value === 'number') return value.toLocaleString()
  return String(value)
}

const KEPT_SETTING_LABELS: Record<AutoConfigureKeptSetting, string> = {
  temperature: FIELD_LABELS.temperature,
  topP: FIELD_LABELS.topP,
  isDangerousCompatible: FIELD_LABELS.isDangerousCompatible,
  pseudoToolMode: 'Tool format',
}

/** What the card says when Auto-Configure has saved a stored profile. */
export function autoConfiguredMessage(
  result: Pick<AutoConfigureResult, 'pseudoToolMode'> | undefined,
  kept: readonly AutoConfigureKeptSetting[],
): string {
  const movedToSimpleJson = result?.pseudoToolMode === 'simple-json' && !kept.includes('pseudoToolMode')
  const base = movedToSimpleJson
    ? 'Profile auto-configured; this route has no native tool calling, so tools now use Simple JSON'
    : 'Profile auto-configured successfully'
  if (kept.length === 0) return base
  const names = kept.map((setting) => KEPT_SETTING_LABELS[setting]).join(', ')
  return `${base}. Left exactly as found: ${names}.`
}
