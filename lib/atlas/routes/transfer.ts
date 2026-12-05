/**
 * Atlas transfer — the handler behind
 * `POST /api/v1/atlas?action=move-to-tier` / `?action=copy-to-tier`
 * `{ entryId, from: { scope, id }, to: { scope, id } }`. Pictures are carried; a move keeps the id. A live
 * entry of the same name at the destination refuses it (`NAME_TAKEN`, 409).
 *
 * A binding of `createItemTransferRoute` (`lib/mount-index/item-transfer-route.ts`);
 * the rules live in `transferAtlasEntry` (`lib/atlas/transfers.ts`).
 *
 * @module lib/atlas/routes/transfer
 */

import { atlasTransferSchema } from '@/lib/schemas/atlas.types';
import { createItemTransferRoute } from '@/lib/mount-index/item-transfer-route';
import { resolveAtlasLocation } from '@/lib/atlas/location';
import { transferAtlasEntry } from '@/lib/atlas/transfers';
import { ATLAS_ITEM_ERRORS } from '@/lib/atlas/routes/responses';

/** `mode` comes from the action (`move-to-tier` / `copy-to-tier`). */
export const handleAtlasTransfer = createItemTransferRoute({
  schema: atlasTransferSchema,
  idKey: 'entryId',
  logTag: '[Atlas transfer]',
  context: 'atlas',
  notFoundLabel: 'Atlas entry',
  resultKey: 'entry',
  errors: ATLAS_ITEM_ERRORS,
  resolveLocation: resolveAtlasLocation,
  find: (location, id) => location.findEntry(id),
  transfer: async (repos, params) => {
    const { stored, entry } = await transferAtlasEntry(repos, params);
    return { stored, landed: entry };
  },
});
