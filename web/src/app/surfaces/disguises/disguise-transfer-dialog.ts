import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { GENERAL_DISGUISE_NAME, type DisguiseContainer } from '@/lib/disguises/container';
import type { ContainerCatalogue } from '@/lib/folder-browser/container-catalogue';
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import { describeDisguiseRefusal } from '@/lib/ui/disguises/refusal';

import { ItemTransferDialog, type ItemTransferWording } from '../item-browser/item-transfer-dialog';
import type { DisguiseMutations } from './disguises-data';

/**
 * Move or copy one disguise to another shelf: a character's vault, a group's
 * or project's store, or Quilltap General. A move keeps the disguise's id; a
 * copy is a new disguise. The folder path and the portraits come along. The
 * port of `DisguiseTransferDialog`
 * (`components/disguises/DisguiseTransferDialog.tsx`).
 */
@Component({
  selector: 'qt-disguise-transfer-dialog',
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
    />`,
})
export class DisguiseTransferDialog {
  readonly disguise = input.required<DisguiseWithOrigin>();
  readonly mode = input.required<'move' | 'copy'>();
  readonly from = input.required<DisguiseContainer>();
  readonly catalogue = input.required<Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>>();
  readonly mutations = input.required<Pick<DisguiseMutations, 'transfer'>>();

  readonly closed = output<void>();

  protected readonly wording = computed<ItemTransferWording>(() => {
    const { name } = this.disguise();
    return {
      title: (verb) => `${verb} "${name}" to another shelf`,
      selectId: 'disguise-transfer-target',
      generalName: GENERAL_DISGUISE_NAME,
      placeholder: 'Choose a shelf',
      done: (mode) => (mode === 'move' ? `"${name}" has changed lodgings` : `A second "${name}" is being run up`),
      describeError: describeDisguiseRefusal,
      failed: (mode) => `The disguise would not ${mode}`,
    };
  });
  protected readonly note = computed(() =>
    this.mode() === 'move'
      ? 'The disguise keeps its identity, its portraits and any letters waiting for it; its folder comes along. Only characters who can reach the new shelf may be given it from now on.'
      : 'The copy is a new disguise with its own identity and copies of the portraits, filed in the same folder at the destination. Letters waiting for the original stay with the original.',
  );
  protected readonly transfer = (to: DisguiseContainer) =>
    this.mutations().transfer({ action: this.mode(), disguiseId: this.disguise().id, from: this.from(), to });
}
