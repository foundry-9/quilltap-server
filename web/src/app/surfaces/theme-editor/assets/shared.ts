import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { NAMED_LICENCES, PROPRIETARY } from '@/lib/ui/theme-editor/assets-model';

import { DestructiveActions } from '../../../ui/destructive-actions';
import { Modal, ModalFooter } from '../../../ui/modal';
import { mintId, valueOf } from '../dom';
import { SelectValue } from '../select-value';

/**
 * A removal confirm: an alertdialog. The words of what happens are the
 * content. The port of `ConfirmRemoveDialog`
 * (`components/theme-editor/assets/shared.tsx`).
 */
@Component({
  selector: 'qt-confirm-remove-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestructiveActions, Modal, ModalFooter],
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    <qt-modal [open]="open()" [title]="title()" role="alertdialog" [busy]="busy()" [dirty]="false" (closed)="closed.emit()">
      <div class="qt-text-small space-y-2"><ng-content /></div>
      <ng-container qtModalFooter>
        <qt-destructive-actions [confirmLabel]="confirmLabel()" busyLabel="Removing…" [busy]="busy()" (confirmed)="confirm()" (cancelled)="closed.emit()" />
      </ng-container>
    </qt-modal>
  `,
})
export class ConfirmRemoveDialog {
  readonly open = input.required<boolean>();
  readonly title = input.required<string>();
  /** The red button's plain verb + noun: "Remove font". */
  readonly confirmLabel = input.required<string>();
  /** Removes it; the dialog closes when this resolves true. */
  readonly remove = input.required<() => Promise<boolean>>();

  readonly closed = output<void>();

  protected readonly busy = signal(false);

  protected async confirm(): Promise<void> {
    this.busy.set(true);
    try {
      if (await this.remove()()) this.closed.emit();
    } finally {
      this.busy.set(false);
    }
  }
}

const OTHER = '__other__';

const isListed = (value: string): boolean => value === PROPRIETARY || NAMED_LICENCES.some((licence) => licence.id === value);

/**
 * A font licence: one of the named licences, another SPDX identifier typed in
 * full, or proprietary. The option shown follows `value`, so a licence set
 * from outside (read from a font) is shown too. The port of `LicencePicker`.
 */
@Component({
  selector: 'qt-licence-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SelectValue],
  host: { class: 'block space-y-2' },
  template: `
    <label [attr.for]="selectId" class="qt-label">{{ label() }}</label>
    <select [id]="selectId" class="qt-select w-full" [qtSelectValue]="shown()" (change)="choose(valueOf($event))">
      <option value="" disabled>Choose a licence…</option>
      @for (licence of NAMED_LICENCES; track licence.id) {
        <option [value]="licence.id">{{ licence.label }} ({{ licence.id }})</option>
      }
      <option [value]="OTHER">Another licence (type its SPDX identifier)</option>
      <option [value]="PROPRIETARY">Proprietary — not freely licensed</option>
    </select>
    @if (shown() === OTHER) {
      <div>
        <label [attr.for]="otherId" class="qt-label">SPDX identifier</label>
        <input
          [id]="otherId"
          class="qt-input w-full"
          maxlength="200"
          placeholder="e.g. GPL-3.0-or-later WITH Font-exception-2.0"
          [value]="value()"
          (input)="changed.emit(valueOf($event))"
        />
      </div>
    }
  `,
})
export class LicencePicker {
  readonly value = input.required<string>();
  /** The label above the picker. */
  readonly label = input('Licence');
  readonly changed = output<string>();

  protected readonly NAMED_LICENCES = NAMED_LICENCES;
  protected readonly OTHER = OTHER;
  protected readonly PROPRIETARY = PROPRIETARY;
  protected readonly selectId = mintId('licence');
  protected readonly otherId = mintId('licence-other');
  protected readonly valueOf = valueOf;

  /** Only needed while "another licence" is chosen and nothing is typed yet. */
  private readonly typingOther = signal(false);
  protected readonly shown = computed(() => {
    const value = this.value();
    if (isListed(value)) return value;
    return value !== '' || this.typingOther() ? OTHER : '';
  });

  protected choose(next: string): void {
    this.typingOther.set(next === OTHER);
    if (next === OTHER) this.changed.emit(isListed(this.value()) ? '' : this.value());
    else this.changed.emit(next);
  }
}

/** The note shown while any font is proprietary. The port of `ProprietaryNote`. */
@Component({
  selector: 'qt-proprietary-note',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <p class="qt-alert-warning qt-text-small" role="note">A font marked proprietary travels with this theme only on your say-so. Whoever shares the theme answers for the right to share the font in it; Quilltap neither checks nor vouches.</p>
  `,
})
export class ProprietaryNote {}
