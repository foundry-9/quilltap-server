/**
 * The Disguise routes' shared answer: the Disguises' own refusals (a
 * `DisguiseRefusal` is its `status` with its `code` in `details`, a foreign
 * portrait a `400`), bound by `itemRefusalErrors` and mapped through the item routes' one error mapping
 * (`itemErrorResponse` / `withItemErrors` in
 * `lib/mount-index/item-folder-routes.ts`), which adds the folder refusals and
 * the archived-character `409` every kind shares.
 *
 * Server-only.
 *
 * @module lib/disguises/routes/responses
 */

import type { ApiResponse } from '@/lib/api/responses';
import { DisguiseRefusal } from '@/lib/disguises/errors';
import { ForeignDisguiseImageError } from '@/lib/disguises/item-images';
import { itemErrorResponse, itemRefusalErrors, type ItemErrorKind } from '@/lib/mount-index/item-folder-routes';

/** The Disguises' own refusals, beside the folder and tombstone ones every kind shares. */
export const DISGUISE_ITEM_ERRORS: ItemErrorKind = itemRefusalErrors({
  noun: 'disguise',
  refusal: DisguiseRefusal,
  foreignImage: { error: ForeignDisguiseImageError, message: "imageFileId must name one of this disguise's own portraits" },
});

/** The response for a Disguise refusal, or rethrow anything else. */
export function disguiseErrorResponse(error: unknown): ApiResponse {
  return itemErrorResponse(DISGUISE_ITEM_ERRORS, error);
}

