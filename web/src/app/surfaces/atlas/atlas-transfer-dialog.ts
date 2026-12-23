import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { GENERAL_ATLAS_NAME, type AtlasContainer } from '@/lib/atlas/container';
import { describeAtlasRefusal } from '@/lib/atlas/refusal';
import type { ContainerCatalogue } from '@/lib/folder-browser/container-catalogue';
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types';

import { ItemTransferDialog, type ItemTransferWording } from '../item-browser/item-transfer-dialog';
import type { AtlasMutations } from './atlas-data';

/**
 * Move or copy one Atlas entry to another tier: a character's vault, a
 * group's or project's store, or Quilltap General. A move keeps the entry's
 * id; a copy is a new entry. The folder path and the pictures come along. The
 * port of `AtlasTransferDialog` (`components/atlas/AtlasTransferDialog.tsx`).
 */
@Component({
  selector: 'qt-atlas-transfer-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemTransferDialog],
  host: { class: 'contents' },
  template: `
    <qt-item-transfer-dialog
      [mode]="mode()"
      [from]="from()"
      [catalogue]="catalogue()"
      [wording]="wording()"
      [note]="note()"
      [transfer]="transfer"
      (closed)="closed.emit()"
    />
  `,
})
export class AtlasTransferDialog {
  readonly entry = input.required<AtlasEntryWithOrigin>();
  readonly mode = input.required<'move' | 'copy'>();
  readonly from = input.required<AtlasContainer>();
  readonly catalogue = input.required<Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>>();
  readonly mutations = input.required<Pick<AtlasMutations, 'transfer'>>();

  readonly closed = output<void>();

  protected readonly wording = computed<ItemTransferWording>(() => {
    const { name } = this.entry();
    return {
      title: (verb) => `${verb} "${name}" to another atlas`,
      selectId: 'atlas-transfer-target',
      generalName: GENERAL_ATLAS_NAME,
      placeholder: 'Choose an atlas',
      done: (mode) => (mode === 'move' ? `"${name}" has been re-charted` : `A fair copy of "${name}" is on its way`),
      describeError: describeAtlasRefusal,
      failed: (mode) => `The entry would not ${mode}`,
    };
  });
  protected readonly note = computed(() =>
    this.mode() === 'move'
      ? 'The entry keeps its identity and its pictures; its folder comes along. Whoever can reach the destination is told of it from now on.'
      : 'The copy is a new entry with its own identity and copies of the pictures, filed in the same folder at the destination.',
  );
  protected readonly transfer = (to: AtlasContainer) =>
    this.mutations().transfer({ action: this.mode(), entryId: this.entry().id, from: this.from(), to });
}
