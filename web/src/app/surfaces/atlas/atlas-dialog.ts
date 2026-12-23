import { Injectable } from '@angular/core';

import type { AtlasDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

import { ItemDialog } from '../item-browser/item-dialog';

export type { AtlasDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

/**
 * The window-level Atlas dialog: `inject(AtlasDialog).open(…)`, with an
 * optional character, group or project to browse, or the chat it was opened
 * from (with that chat's project, when it has one). The port of
 * `AtlasDialogProvider` (`components/providers/atlas-dialog-provider.tsx`).
 */
@Injectable({ providedIn: 'root' })
export class AtlasDialog extends ItemDialog<AtlasDialogContext> {
  protected readonly load = () => import('./atlas-control-dialog').then((m) => m.AtlasControlDialog);
}
