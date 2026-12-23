import { Injectable } from '@angular/core';

import type { InventoryDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

import { ItemDialog } from '../item-browser/item-dialog';

export type { InventoryDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

/**
 * The window-level Inventory dialog: `inject(InventoryDialog).open(…)`, with
 * an optional character to preselect, a chat (which adds the equip controls
 * and the *Carrying now* pane) or a project or group to browse. The port of
 * `InventoryDialogProvider`
 * (`components/providers/inventory-dialog-provider.tsx`).
 */
@Injectable({ providedIn: 'root' })
export class InventoryDialog extends ItemDialog<InventoryDialogContext> {
  protected readonly load = () => import('./inventory-control-dialog').then((m) => m.InventoryControlDialog);
}
