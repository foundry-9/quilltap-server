/**
 * How a roll Pascal holds is worded and its pins are kept, shared by both UIs
 * (5.0 port). The run itself is only ever worked out by the server.
 *
 * @module lib/ui/custom-tools/intervention
 */

import { formatValue } from '@/lib/pascal/expressions'
import type { InterventionOverrides } from '@/lib/pascal/intervention/overrides'
import type { When, WhenObject } from '@/lib/pascal/custom-tool.types'

import { COMPARATOR_LABELS } from './comparator-labels'

/** A row's `when`, summarised for the outcome list. */
export function summarizeWhen(when: When): string {
  if (when === true) return 'otherwise'
  const groups = Array.isArray(when) ? when : [when]
  return groups.map(summarizeGroup).join(' or ')
}

function summarizeGroup(group: WhenObject): string {
  const parts: string[] = []
  const comparators = (subject: string, comparator: Record<string, unknown> | undefined) => {
    if (!comparator) return
    for (const [key, label] of Object.entries(COMPARATOR_LABELS)) {
      const operand = comparator[key]
      if (operand === undefined) continue
      const shown =
        typeof operand === 'object' && operand !== null && '$param' in operand
          ? `params.${(operand as { $param: string }).$param}`
          : typeof operand === 'number'
            ? formatValue(operand)
            : JSON.stringify(operand)
      parts.push(`${subject} ${label} ${shown}`)
    }
  }
  comparators('value', group as unknown as Record<string, unknown>)
  comparators('roll', group.roll as Record<string, unknown> | undefined)
  for (const [name, comparator] of Object.entries(group.params ?? {})) comparators(`params.${name}`, comparator)
  for (const [key, comparator] of Object.entries(group.metadata ?? {})) comparators(`metadata.${key}`, comparator)
  if (group.llm) {
    if (group.llm.ok !== undefined) parts.push(group.llm.ok ? 'consult answered' : 'consult failed')
    comparators('answer', group.llm as Record<string, unknown>)
  }
  const other = ['state', 'progress', 'inventory', 'inventoryCount', 'inventoryAggregate'].filter(
    (key) => (group as Record<string, unknown>)[key] !== undefined,
  )
  if (other.length > 0) parts.push(`${other.join(', ')} tests`)
  return parts.length > 1 ? `(${parts.join(' and ')})` : (parts[0] ?? 'always')
}

/** An edited effect value is a literal: a boolean, a number, or the text as typed. */
export function literalFrom(text: string): number | string | boolean {
  if (text === 'true') return true
  if (text === 'false') return false
  const n = Number(text)
  return text.trim() !== '' && Number.isFinite(n) ? n : text
}

/** Said when the run posed no consult because nothing in it reads the answer. */
export const CONSULT_NOT_POSED =
  'No question was put to the oracle — nothing in this run reads its answer. Re-ask will put it.'

/** Drop a key from the overrides — the reset control. */
export function unpin<K extends keyof InterventionOverrides>(overrides: InterventionOverrides, key: K): InterventionOverrides {
  const { [key]: _gone, ...rest } = overrides
  return rest
}
