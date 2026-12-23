import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';

/**
 * The optional passphrase and, once one is typed, its confirmation: the port
 * of `PassphraseFields` in `app/setup/page.tsx`.
 */
@Component({
  selector: 'qt-passphrase-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // A box: the setup card spaces its children with space-y-4.
  host: { class: 'block' },
  template: `
    <div class="space-y-3">
      <div>
        <label [attr.for]="fieldId() + '-f0'" class="qt-text-label block mb-1">Passphrase (optional)</label>
        <input
          [id]="fieldId() + '-f0'"
          type="password"
          [value]="passphrase()"
          (input)="passphrase.set($any($event.target).value)"
          placeholder="Leave empty for no passphrase"
          class="qt-input w-full p-2"
          [disabled]="disabled()"
        />
        <p class="qt-text-xs qt-text-muted mt-1">{{ hint() }}</p>
      </div>
      @if (passphrase()) {
        <div>
          <label [attr.for]="fieldId() + '-f1'" class="qt-text-label block mb-1">Confirm passphrase</label>
          <input
            [id]="fieldId() + '-f1'"
            type="password"
            [value]="confirmPassphrase()"
            (input)="confirmPassphrase.set($any($event.target).value)"
            placeholder="Confirm your passphrase"
            class="qt-input w-full p-2"
            [disabled]="disabled()"
          />
        </div>
      }
    </div>
  `,
})
export class PassphraseFields {
  /** The prefix of the two fields' ids. */
  readonly fieldId = input.required<string>();
  readonly passphrase = model.required<string>();
  readonly confirmPassphrase = model.required<string>();
  readonly disabled = input(false);
  /** The line under the passphrase field. */
  readonly hint = input.required<string>();
}
