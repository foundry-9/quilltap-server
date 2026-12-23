/**
 * The words for a refusal the Inventory's routes answered with a code. Shared
 * by the React and the Angular Inventory. Client-safe: pure.
 *
 * @module lib/inventory/refusal
 */

import { getErrorMessage } from '@/lib/error-utils'
import { InventoryRequestError } from '@/lib/inventory/request'

/** The archived characters an `ARCHIVED_DEPENDENTS` refusal names, as one line. */
export function archivedHolderNames(error: InventoryRequestError): string {
  return ((error.details.characters as Array<{ name?: string | null }> | undefined) ?? [])
    .map((c) => c.name ?? 'an archived character')
    .join(', ')
}

/** The words for a refusal the server answered with a code. */
export function describeInventoryRefusal(error: unknown, fallback: string): string {
  if (error instanceof InventoryRequestError) {
    if (error.code === 'CAP_EXCEEDED') {
      const name = String(error.details.itemName ?? 'That object')
      const cap = Number(error.details.cap ?? 1)
      return `"${name}" can be carried at most ${cap} at a time — set one down before taking up another.`
    }
    if (error.code === 'NOT_COPYABLE') {
      const count = Array.isArray(error.details.itemIds) ? error.details.itemIds.length : 1
      return count === 1
        ? 'That object is one of a kind and cannot be copied — tick "Can be copied" in its editor first, or move it instead.'
        : `${count} of those objects are one of a kind and cannot be copied — tick "Can be copied" in their editors first, or move them instead.`
    }
    // The title lint's refusal is one line per collision; a toast shows it as one line.
    if (error.code === 'TITLE_SHADOW' || error.code === 'TITLE_CHECK_UNAVAILABLE') {
      return error.message.split('\n').map((line) => line.trim()).join('; ')
    }
    return error.message
  }
  return getErrorMessage(error, fallback)
}
