import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

import { Icon } from '../../ui/icon';
import { Modal, ModalFooter, ModalTitle } from '../../ui/modal';
import { characterRequest } from './character-request';

const DISCARD_FAILURE = 'Failed to discard the bundle';

/**
 * After a rehydration, asks whether the archive bundle, left on the shelf as
 * cheap insurance, stays there.
 */
@Component({
  selector: 'qt-rehydrate-bundle-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalFooter, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [busy]="working()"
      [headerless]="true"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="flex-1 min-h-0 flex flex-col"
      footerClass="px-6 py-4 qt-bg-muted border-t qt-border-default flex gap-3 justify-end flex-shrink-0 rounded-b-2xl"
      (closed)="closed.emit()"
    >
      <div class="px-6 py-4 border-b qt-border-default flex items-center gap-3 flex-shrink-0">
        <qt-icon name="folder" class="w-6 h-6 qt-text-secondary" />
        <qt-modal-title titleClass="qt-dialog-title qt-text">The empty bundle remains on the shelf</qt-modal-title>
      </div>

      <div class="px-6 py-5 space-y-4 overflow-y-auto flex-1">
        @if (warnings().length > 0) {
          <p class="qt-text-small">
            {{ characterName() }} is unpacked, though not every last item has returned to its accustomed place:
          </p>
          <ul class="list-disc pl-5 space-y-1 qt-text-small" data-testid="rehydrate-warnings">
            @for (warning of warnings(); track $index) {
              <li class="break-words">{{ warning }}</li>
            }
          </ul>
        } @else {
          <p class="qt-text-small">
            {{ characterName() }} is fully unpacked — memories, correspondence and photographs all back where they belong.
          </p>
        }
        <p class="qt-text-small">
          The sealed bundle they travelled in still sits in the file library, and keeping it costs nothing but shelf space: it is a spare copy of everything the archive held, exactly as it was.
        </p>
        <p class="qt-text-small qt-text-secondary">
          Discard it and the spare copy is gone for good — though of course you can always archive {{ characterName() }} afresh, which packs a new bundle from their current state.
        </p>
        @if (error(); as message) {
          <p class="qt-text-small qt-text-danger">{{ message }}</p>
        }
      </div>

      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="working()" (click)="discard()">
          {{ working() ? 'Clearing the shelf…' : 'Discard the Bundle' }}
        </button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="working()" (click)="closed.emit()">Keep It</button>
      </ng-container>
    </qt-modal>
  `,
})
export class RehydrateBundleDialog {
  readonly characterName = input.required<string>();
  /** The archive file the rehydration left behind. */
  readonly bundleFileId = input.required<string>();
  /** What the rehydration could not put back, or left where it was. */
  readonly warnings = input<readonly string[]>([]);
  readonly closed = output<void>();
  /** The bundle was deleted; `closed` follows. */
  readonly discarded = output<void>();

  protected readonly working = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async discard(): Promise<void> {
    this.working.set(true);
    this.error.set(null);
    try {
      await characterRequest(`/api/v1/files/${this.bundleFileId()}`, { method: 'DELETE' }, DISCARD_FAILURE);
      this.discarded.emit();
      this.closed.emit();
    } catch (error) {
      this.error.set(getErrorMessage(error, DISCARD_FAILURE));
    } finally {
      this.working.set(false);
    }
  }
}
