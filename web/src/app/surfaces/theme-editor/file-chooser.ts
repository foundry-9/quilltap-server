import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * A button that opens the file picker; the files chosen go to `chosen`, and
 * the input is cleared for the next choice. The port of `FileChooser`
 * (`components/theme-editor/assets/shared.tsx`).
 */
@Component({
  selector: 'qt-file-chooser',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <button type="button" [class]="buttonClass()" [disabled]="disabled()" (click)="picker.click()">{{ label() }}</button>
    <input
      #picker
      type="file"
      class="sr-only"
      tabindex="-1"
      aria-hidden="true"
      [attr.aria-label]="label()"
      [attr.accept]="accept()"
      [multiple]="multiple()"
      (change)="take(picker)"
    />
  `,
})
export class FileChooser {
  readonly label = input.required<string>();
  readonly accept = input.required<string>();
  readonly multiple = input(false);
  readonly disabled = input(false);
  readonly buttonClass = input('qt-button qt-button-secondary qt-button-sm');

  readonly chosen = output<File[]>();

  protected take(picker: HTMLInputElement): void {
    const files = Array.from(picker.files ?? []);
    picker.value = '';
    if (files.length > 0) this.chosen.emit(files);
  }
}
