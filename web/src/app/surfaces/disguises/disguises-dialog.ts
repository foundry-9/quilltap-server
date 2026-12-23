import { Injectable } from '@angular/core';

import type { DisguisesDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

import { ItemDialog } from '../item-browser/item-dialog';

export type { DisguisesDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

/**
 * The window-level Disguises dialog: `inject(DisguisesDialog).open(…)`, with
 * an optional character, group or project whose shelf to browse, or the chat
 * it was opened from (with that chat's project, when it has one). The port of
 * `DisguisesDialogProvider` (`components/providers/disguises-dialog-provider.tsx`).
 */
@Injectable({ providedIn: 'root' })
export class DisguisesDialog extends ItemDialog<DisguisesDialogContext> {
  protected readonly load = () => import('./disguises-control-dialog').then((m) => m.DisguisesControlDialog);
}
