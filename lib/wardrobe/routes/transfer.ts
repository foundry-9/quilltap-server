/**
 * Wardrobe transfer — the handler behind
 * `POST /api/v1/wardrobe?action=move-to-tier` / `?action=copy-to-tier`.
 *
 *   Moves or copies one wardrobe item between wardrobe tiers — a thin
 *   wrapper over `transferWardrobeItem` (`lib/wardrobe/transfers.ts`), which
 *   holds the rules. The destinations the dialog offers come from the shared
 *   container catalogue, not from here.
 */

import { z } from 'zod'
import type { RequestContext } from '@/lib/api/middleware'
import { successResponse, badRequest, conflict, errorResponse, notFound, serverError } from '@/lib/api/responses'
import { isDomainError } from '@/lib/domain-error'
import { ItemRefusal } from '@/lib/mount-index/item-refusals'
import { CharacterArchivedError } from '@/lib/database/repositories/characters.repository'
import { logger } from '@/lib/logger'
import {
  WardrobeTransferRefusedError,
  WardrobeTransferSourceNotFoundError,
  transferWardrobeItem,
  wardrobeTransferRequestSchema,
} from '@/lib/wardrobe/transfers'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { toError } from '@/lib/error-utils'

/**
 * Transfer one item. `mode` comes from the action (`move-to-tier` /
 * `copy-to-tier`).
 */
export function handleWardrobeTransfer(mode: 'move' | 'copy') {
  return async (req: Request, { user, repos }: RequestContext) => {
    try {
      const raw = (await req.json()) as Record<string, unknown>
      const body = wardrobeTransferRequestSchema.parse({ ...raw, action: mode })
      const { unresolvedComponentIds, ...result } = await transferWardrobeItem(repos, user.id, body)
      return successResponse({
        ...result,
        ...(unresolvedComponentIds.length > 0 ? { unresolvedComponentIds } : {}),
      })
    } catch (error) {
      if (error instanceof z.ZodError) {
        return badRequest(error.issues.map((issue) => issue.message).join('; '))
      }
      if (error instanceof WardrobeTransferSourceNotFoundError) return notFound('Wardrobe item')
      if (error instanceof WardrobeTransferRefusedError) return badRequest(error.message)
      // A move that lost a race to another move of the same item (409).
      if (error instanceof ItemRefusal) {
        logger.info('[WardrobeTransfers v1] Transfer refused', { code: error.code })
        return errorResponse(error.message, error.status, { details: { code: error.code, ...error.details } })
      }
      if (error instanceof CharacterArchivedError) {
        return conflict('An archived character\'s wardrobe cannot be changed')
      }
      // Any other refusal (a store that is gone or being converted, a file at the path of the item's folder there) has its own answer, and so has a read that failed.
      if (isDomainError(error) || isUnreadableError(error)) throw error
      logger.error('[WardrobeTransfers v1] Failed to transfer item', {}, toError(error))
      return serverError('Failed to transfer wardrobe item')
    }
  }
}
