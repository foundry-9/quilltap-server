import { ChangeDetectionStrategy, Component, inject, output, viewChild } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { Modal, ModalTitle } from '../../../ui/modal';
import { ToastService } from '../../../ui/toast.service';
import { SummonWizard } from './summon-wizard';

/**
 * Summon From Lore over the Salon's Add Character dialog: the wizard, whose
 * one new character is handed back to be seated. The port of
 * `SummonFromLoreModal` (`components/chat/SummonFromLoreModal.tsx`). Mount it
 * with `@if`; the wizard is a chunk of its own, loaded when this opens.
 *
 * @example
 * <qt-summon-from-lore-modal (summoned)="choose($event)" (closed)="summoning.set(false)" />
 */
@Component({
  selector: 'qt-summon-from-lore-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle, SummonWizard],
  host: { class: 'contents' },
  template: `
    <!-- Its card keeps its own look, padded and scrolling as one piece. -->
    <qt-modal
      #modal
      [headerless]="true"
      [dirty]="wizard()?.dirty() ?? false"
      [busy]="wizard()?.busy() ?? false"
      maxWidth="4xl"
      dialogClass="overflow-y-auto rounded-2xl border qt-border-default qt-bg-card p-6 shadow-2xl"
      bodyClass=""
      (closed)="closed.emit()"
    >
      <div class="flex items-center justify-between mb-4">
        <qt-modal-title titleClass="qt-dialog-title qt-text">Summon From Lore</qt-modal-title>
        <button
          type="button"
          class="inline-flex items-center justify-center rounded-lg border qt-border-default qt-bg-card px-3 py-1.5 text-sm qt-text-primary qt-shadow-sm hover:qt-bg-muted"
          (click)="modal.requestClose()"
        >
          Close
        </button>
      </div>
      @defer (on immediate) {
        <qt-summon-wizard #wizard (summoned)="seat($event)" (closed)="closed.emit()" />
      } @placeholder {
        <p class="qt-text-muted p-8 text-center">Rousing the summoning apparatus…</p>
      }
    </qt-modal>
  `,
})
export class SummonFromLoreModal {
  readonly closed = output<void>();
  /** The one character summoned. */
  readonly summoned = output<string>();

  // By name, not by class, so the wizard stays in a chunk of its own.
  protected readonly wizard = viewChild<SummonWizard>('wizard');
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  protected seat(ids: string[]): void {
    if (ids.length === 0) {
      this.toasts.error('The summoning came back empty-handed — do try again.');
      return;
    }
    if (ids.length > 1) {
      this.toasts.error('That conjuration produced more than one soul — repair to Aurora to sort them out.');
      return;
    }
    // The picker's roster must know them before they can be chosen.
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.all });
    this.summoned.emit(ids[0]);
    this.closed.emit();
  }
}
