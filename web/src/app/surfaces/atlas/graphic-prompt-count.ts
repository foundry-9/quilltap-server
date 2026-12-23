import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { ATLAS_GRAPHIC_PROMPT_SOFT_LIMIT } from '@/lib/schemas/atlas.types';

/**
 * The graphic prompt's count line and, past the soft limit, its warning. It
 * never blocks a save. The port of `GraphicPromptCount`
 * (`components/atlas/atlas-entry-editor.tsx`).
 */
@Component({
  selector: 'qt-graphic-prompt-count',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div [attr.id]="countId()" aria-live="polite" class="space-y-0.5">
      <p class="qt-text-xs" [class]="over() ? 'qt-text-warning' : 'qt-text-secondary'">{{ length() }} / {{ limit }} characters</p>
      @if (over()) {
        <p class="qt-text-xs qt-text-warning" data-testid="atlas-graphic-prompt-warning">
          Warning: past {{ limit }} characters the painters tend to skim. It will still be saved —
          but a short, vivid sketch serves a picture better than a treatise.
        </p>
      }
    </div>
  `,
})
export class GraphicPromptCount {
  readonly length = input.required<number>();
  /** The `id` the field's `aria-describedby` names. */
  readonly countId = input<string>();

  protected readonly limit = ATLAS_GRAPHIC_PROMPT_SOFT_LIMIT;
  protected readonly over = computed(() => this.length() > this.limit);
}
