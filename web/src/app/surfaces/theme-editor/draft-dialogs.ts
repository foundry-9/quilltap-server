import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import type { DraftDetail } from '@/lib/themes/drafts/types';

import { ThemeService } from '../../theme/theme.service';
import { DestructiveActions } from '../../ui/destructive-actions';
import { Modal, ModalFooter, ModalTitle } from '../../ui/modal';
import { mintId, valueOf } from './dom';
import { injectCreateThemeDraft, injectDeleteThemeDraft } from './drafts-data';
import { SelectValue } from './select-value';

const BLANK = 'default';

/**
 * "New theme": a name and what to start from (blank or an installed theme).
 * The port of `NewDraftDialog` (`components/theme-editor/DraftDialogs.tsx`).
 * Mounted while it is open.
 */
@Component({
  selector: 'qt-new-draft-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, SelectValue],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Commission a new theme"
      subtitle="Name it, and say whether to begin on a blank canvas or from a theme already in the wardrobe."
      [busy]="create.isPending()"
      [dirty]="false"
      (closed)="close()"
    >
      <form class="space-y-4" (submit)="$event.preventDefault(); submit()">
        <div>
          <label [attr.for]="nameId" class="qt-label">Name</label>
          <input
            data-autofocus
            [id]="nameId"
            class="qt-input w-full"
            maxlength="120"
            [value]="name()"
            [attr.aria-invalid]="error() ? 'true' : null"
            [attr.aria-describedby]="error() ? errorId : null"
            (input)="name.set(valueOf($event))"
          />
        </div>
        <div>
          <label [attr.for]="fromId" class="qt-label">Start from</label>
          <select [id]="fromId" class="qt-select w-full" [qtSelectValue]="from()" (change)="from.set(valueOf($event))">
            <option [value]="BLANK">A blank canvas (the house default)</option>
            @for (theme of startable(); track theme.id) {
              <option [value]="theme.id">A copy of {{ theme.name }}</option>
            }
          </select>
        </div>
        @if (error()) {
          <p [id]="errorId" role="alert" class="qt-text-small qt-text-destructive">{{ error() }}</p>
        }
      </form>
      <ng-container qtModalFooter>
        <div class="flex gap-2 justify-end">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="create.isPending()" (click)="close()">Cancel</button>
          <button type="button" class="qt-button qt-button-primary" [disabled]="create.isPending() || !name().trim()" (click)="submit()">{{ create.isPending() ? 'Preparing the canvas…' : 'Begin' }}</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class NewDraftDialog {
  readonly closed = output<void>();
  readonly created = output<DraftDetail>();

  private readonly theme = inject(ThemeService);
  protected readonly create = injectCreateThemeDraft();
  protected readonly BLANK = BLANK;
  protected readonly nameId = mintId('new-theme');
  protected readonly fromId = mintId('new-theme-from');
  protected readonly errorId = mintId('new-theme-error');
  protected readonly valueOf = valueOf;

  protected readonly name = signal('');
  protected readonly from = signal(BLANK);
  protected readonly error = signal<string | null>(null);
  protected readonly startable = computed(() => this.theme.availableThemes().filter((theme) => theme.source === 'bundle'));

  protected close(): void {
    if (!this.create.isPending()) this.closed.emit();
  }

  protected async submit(): Promise<void> {
    const name = this.name().trim();
    if (!name) {
      this.error.set('A theme must be called something, however modest.');
      return;
    }
    this.error.set(null);
    try {
      const from = this.from();
      this.created.emit(await this.create.mutateAsync({ name, from: from === BLANK ? undefined : from }));
    } catch (error) {
      this.error.set(apiErrorMessage(error, 'The atelier could not begin that theme.'));
    }
  }
}

/** The delete confirm: an alertdialog, since a deleted draft is gone. The port of `DeleteDraftDialog`. */
@Component({
  selector: 'qt-delete-draft-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestructiveActions, Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal [open]="draft() !== null" role="alertdialog" [headerless]="true" dialogClass="p-6" [busy]="remove.isPending()" (closed)="close()">
      <div class="space-y-3 mb-6">
        <qt-modal-title class="*:mb-3" titleClass="qt-heading-4">Delete “{{ draft()?.name }}”?</qt-modal-title>
        <p class="qt-text-small qt-text-secondary">The draft and every file in its folder go into the dustbin for good. An installed copy, if you made one, stays where it is.</p>
        @if (error()) {
          <p role="alert" class="qt-text-small qt-text-destructive">{{ error() }}</p>
        }
      </div>
      <qt-destructive-actions confirmLabel="Delete draft" busyLabel="Sweeping…" [busy]="remove.isPending()" (confirmed)="confirm()" (cancelled)="close()" />
    </qt-modal>
  `,
})
export class DeleteDraftDialog {
  readonly draft = input.required<{ id: string; name: string } | null>();
  readonly closed = output<void>();
  readonly deleted = output<string>();

  protected readonly remove = injectDeleteThemeDraft();
  protected readonly error = signal<string | null>(null);

  protected close(): void {
    if (this.remove.isPending()) return;
    this.error.set(null);
    this.closed.emit();
  }

  protected async confirm(): Promise<void> {
    const draft = this.draft();
    if (!draft) return;
    this.error.set(null);
    try {
      await this.remove.mutateAsync(draft.id);
      this.deleted.emit(draft.id);
    } catch (error) {
      this.error.set(apiErrorMessage(error, 'The draft declined to be swept away.'));
    }
  }
}
