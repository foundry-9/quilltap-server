/**
 * Inventory transfer — the handler behind
 * `POST /api/v1/inventory?action=move-to-tier` / `?action=copy-to-tier`
 * `{ itemId, from: { scope, id }, to: { scope, id } }`.
 *
 * A binding of `createItemTransferRoute` (`lib/mount-index/item-transfer-route.ts`).
 * The rules (id kept on a move, `canCopy` on a copy, kits kept whole,
 * pictures carried) live in `transferInventoryItem`
 * (`lib/inventory/transfers.ts`), which `inventory_give` shares.
 *
 * @module lib/inventory/routes/transfer
 */

import { inventoryTransferSchema } from '@/lib/schemas/inventory.types';
import { createItemTransferRoute } from '@/lib/mount-index/item-transfer-route';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { transferInventoryItem } from '@/lib/inventory/transfers';
import { INVENTORY_ITEM_ERRORS } from '@/lib/inventory/routes/responses';

/** `mode` comes from the action (`move-to-tier` / `copy-to-tier`). */
export const handleInventoryTransfer = createItemTransferRoute({
  schema: inventoryTransferSchema,
  idKey: 'itemId',
  logTag: '[Inventory transfer]',
  context: 'inventory',
  notFoundLabel: 'Inventory object',
  resultKey: 'item',
  errors: INVENTORY_ITEM_ERRORS,
  resolveLocation: resolveInventoryLocation,
  find: (location, id) => location.findItem(id),
  transfer: async (repos, params) => {
    const { stored, item } = await transferInventoryItem(repos, params);
    return { stored, landed: item };
  },
});
