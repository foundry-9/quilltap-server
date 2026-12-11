/**
 * Small rules the Atlas and Disguises browsers share, stated once: whether a
 * row lives in the tier being browsed, and how a coded refusal reads. Pure.
 *
 * @module components/item-browser/item-tier
 */

import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container'
import { getErrorMessage } from '@/lib/error-utils'

/** True when an item lives in the tier being browsed (one with no origin does). */
export function canManageInTier(
  container: WardrobeContainer | null,
  item: { origin?: { scope: WardrobeContainer['scope']; id: string | null } | null },
): boolean {
  if (!container) return false
  if (!item.origin) return true
  if (item.origin.scope !== container.scope) return false
  return container.scope === 'general' || item.origin.id === container.id
}

/** A family's request error (`createItemRequest`), as a refusal is read. */
type CodedRequestError = abstract new (...args: never[]) => {
  message: string
  code: string | null
  details: Record<string, unknown>
}

/**
 * The words for a refusal the server answered with a code: `NAME_TAKEN` in the
 * family's own sentence, any other coded refusal in the server's words, and
 * anything else as its message or `fallback`.
 */
export function describeItemRefusal(
  error: unknown,
  fallback: string,
  family: { RequestError: CodedRequestError; nameTaken: (name: string) => string },
): string {
  if (error instanceof family.RequestError) {
    if (error.code === 'NAME_TAKEN') {
      return family.nameTaken(typeof error.details.name === 'string' ? error.details.name : 'that name')
    }
    return error.message
  }
  return getErrorMessage(error, fallback)
}
