/**
 * The Disguise routes' shared answer: the Disguises' own refusals (a
 * `DisguiseRefusal` is its `status` with its `code` in `details`, a foreign
 * portrait a `400`), mapped through the item routes' one error mapping
 * (`itemErrorResponse` / `withItemErrors` in
 * `lib/mount-index/item-folder-routes.ts`), which adds the folder refusals and
 * the archived-character `409` every kind shares.
 *
 * Server-only.
 *
 * @module lib/disguises/routes/responses
 */

import type { NextResponse } from 'next/server';
import { badRequest, errorResponse } from '@/lib/api/responses';
import { DisguiseRefusal } from '@/lib/disguises/errors';
import { ForeignDisguiseImageError } from '@/lib/disguises/item-images';
import { itemErrorResponse, withItemErrors, type ItemErrorKind } from '@/lib/mount-index/item-folder-routes';

/** The Disguises' own refusals, beside the folder and tombstone ones every kind shares. */
export const DISGUISE_ITEM_ERRORS: ItemErrorKind = {
  noun: 'disguise',
  refusals: (error) => {
    if (error instanceof DisguiseRefusal) {
      return errorResponse(error.message, error.status, { code: error.code, ...error.details });
    }
    if (error instanceof ForeignDisguiseImageError) return badRequest("imageFileId must name one of this disguise's own portraits");
    return null;
  },
};

/** The response for a Disguise refusal, or rethrow anything else. */
export function disguiseErrorResponse(error: unknown): NextResponse {
  return itemErrorResponse(DISGUISE_ITEM_ERRORS, error);
}

/** Wrap a route handler so any Disguise refusal it throws answers through {@link disguiseErrorResponse}. */
export const withDisguiseErrors = withItemErrors(DISGUISE_ITEM_ERRORS);
