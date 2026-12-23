/**
 * How Auto-Configure's figures are listed: each field's name, their order and
 * the wording of a value. Pure; shared by the React and Angular profile
 * editors (5.0 port).
 *
 * @module lib/ui/profiles/auto-configure-sources
 */

import { getModelCapability } from '@/lib/llm/model-capability'
import type { AutoConfigureField, AutoConfigureResult } from '@/lib/services/auto-configure.types'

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
