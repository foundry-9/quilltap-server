/**
 * Disguise transfer — the handler behind
 * `POST /api/v1/disguises?action=move-to-tier` / `?action=copy-to-tier`
 * `{ disguiseId, from: { scope, id }, to: { scope, id } }`. Portraits are
 * carried; a move keeps the id. A live disguise of the same name at the
 * destination refuses it (`NAME_TAKEN`, 409).
 *
 * A binding of `createItemTransferRoute` (`lib/mount-index/item-transfer-route.ts`);
 * the rules live in `transferDisguise` (`lib/disguises/transfers.ts`).
 *
 * @module lib/disguises/routes/transfer
 */

import { disguiseTransferSchema } from '@/lib/schemas/disguise.types';
import { createItemTransferRoute } from '@/lib/mount-index/item-transfer-route';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { transferDisguise } from '@/lib/disguises/transfers';
import { DISGUISE_ITEM_ERRORS } from '@/lib/disguises/routes/responses';

/** `mode` comes from the action (`move-to-tier` / `copy-to-tier`). */
export const handleDisguiseTransfer = createItemTransferRoute({
  schema: disguiseTransferSchema,
  idKey: 'disguiseId',
  logTag: '[Disguise transfer]',
  context: 'disguises',
  notFoundLabel: 'Disguise',
  resultKey: 'disguise',
  errors: DISGUISE_ITEM_ERRORS,
  resolveLocation: resolveDisguiseLocation,
  find: (location, id) => location.findDisguise(id),
  transfer: async (repos, params) => {
    const { stored, disguise } = await transferDisguise(repos, params);
    return { stored, landed: disguise };
  },
});
