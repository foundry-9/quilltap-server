import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { Icon } from '../../ui/icon';
import { Modal, ModalFooter, ModalTitle } from '../../ui/modal';

/**
 * Asks before a character is archived, saying what is packed away and what
 * stays. The port of `ArchiveCharacterDialog`
 * (`app/aurora/[id]/components/ArchiveCharacterDialog.tsx`). `archive` runs
 * the deed; the dialog is busy until it settles.
 */
@Component({
  selector: 'qt-archive-character-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalFooter, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal
      role="alertdialog"
      [busy]="working()"
      [headerless]="true"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="flex-1 min-h-0 flex flex-col"
      footerClass="px-6 py-4 qt-bg-muted border-t qt-border-default flex gap-3 justify-end flex-shrink-0 rounded-b-2xl"
      (closed)="closed.emit()"
    >
      <div class="px-6 py-4 border-b qt-border-default flex items-center gap-3 flex-shrink-0">
        <qt-icon name="folder" class="w-6 h-6 qt-text-secondary" />
        <qt-modal-title titleClass="qt-dialog-title qt-text">Set {{ characterName() }} resting in the archive?</qt-modal-title>
      </div>

      <div class="px-6 py-5 space-y-4 overflow-y-auto flex-1">
        <p class="qt-text-small">
          Archiving packs the whole of {{ characterName() }} — every last letter and photograph — into a single sealed bundle on the archive shelf, then clears the heavier effects from the working rooms. Nothing is lost; it is merely put away, and rehydrating unpacks it all again.
        </p>

        <div class="rounded-lg border qt-border-default qt-bg-muted/50 p-4 space-y-1.5">
          <p class="qt-text-label">Packed into the bundle and cleared away:</p>
          <ul class="qt-text-small qt-text-secondary list-disc pl-5 space-y-0.5">
            <li>Their memories (the Commonplace Book falls silent)</li>
            <li>Their correspondence — the whole of the mail folder</li>
            <li>Every photograph beyond the portrait itself</li>
            <li>Their conversation summaries</li>
          </ul>
        </div>

        <div class="rounded-lg border qt-border-default qt-bg-muted/50 p-4 space-y-1.5">
          <p class="qt-text-label">Kept in place, exactly as it stands:</p>
          <ul class="qt-text-small qt-text-secondary list-disc pl-5 space-y-0.5">
            <li>Who they are — every character field, still readable on their page</li>
            <li>Their portrait, so old conversations keep their face</li>
            <li>Their wardrobe</li>
            <li>Every chat they took part in, word for word</li>
            <li>What <em>other</em> characters remember about them — archiving silences the character, not everyone's memory of them</li>
          </ul>
        </div>

        <p class="qt-text-small qt-text-secondary">
          While archived they take no turns, receive no letters, and answer no queries. The bundle is sealed with your passphrase and rests at <span class="font-mono text-xs">files/&lt;id&gt;/character-archive.qtap</span>.
        </p>
      </div>

      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="working()" (click)="closed.emit()">Leave Them Be</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="working()" (click)="confirm()">
          {{ working() ? 'Packing the bundle…' : 'Archive' }}
        </button>
      </ng-container>
    </qt-modal>
  `,
})
export class ArchiveCharacterDialog {
  readonly characterName = input.required<string>();
  readonly archive = input.required<() => Promise<void>>();
  readonly closed = output<void>();
  protected readonly working = signal(false);

  protected async confirm(): Promise<void> {
    this.working.set(true);
    try {
      await this.archive()();
    } finally {
      this.working.set(false);
    }
  }
}
