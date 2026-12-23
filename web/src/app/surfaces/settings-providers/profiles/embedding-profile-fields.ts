import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

let nextFieldId = 0;

/**
 * The embedding profile's own field, the vector size the model should answer
 * with: the port of `EmbeddingProfileFields`
 * (`components/profiles/EmbeddingProfileFields.tsx`). Truncation and L2
 * normalisation are set through the API; the editor has never offered them.
 */
@Component({
  selector: 'qt-embedding-profile-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <label class="qt-label mb-1" [attr.for]="id">Dimensions (optional)</label>
    <input
      #box
      type="text"
      name="dimensions"
      class="qt-input"
      placeholder="1536"
      [id]="id"
      [value]="dimensions()"
      (input)="dimensionsChanged.emit(box.value)"
    />
    <p class="mt-1 qt-text-xs">Leave empty to use the model's default dimensions</p>
  `,
})
export class EmbeddingProfileFields {
  readonly dimensions = input.required<string>();
  readonly dimensionsChanged = output<string>();
  protected readonly id = `qt-embedding-dimensions-${++nextFieldId}`;
}
