import { Injectable } from '@angular/core';

import type { WardrobeDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

import { ItemDialog } from '../item-browser/item-dialog';

export type { WardrobeDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

/**
 * The window-level Wardrobe dialog: `inject(WardrobeDialog).open(…)`, with an
 * optional character to preselect and a chat (which adds the Live outfit and
 * History tabs, and Try on). The port of `WardrobeDialogProvider`
 * (`components/providers/wardrobe-dialog-provider.tsx`).
 */
@Injectable({ providedIn: 'root' })
export class WardrobeDialog extends ItemDialog<WardrobeDialogContext> {
  protected readonly load = () => import('./wardrobe-control-dialog').then((m) => m.WardrobeControlDialog);
}
