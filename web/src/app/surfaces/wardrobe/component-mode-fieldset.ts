import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { COMPONENT_MODE_NOTE, componentModeOptions, type ComponentMode } from '@/lib/ui/wardrobe/component-mode';

/**
 * "What about the components?": the all-or-nothing choice offered when an
 * outfit is moved or copied, to another wardrobe or to a folder. The port of
 * `WardrobeComponentModeFieldset`
 * (`components/wardrobe/WardrobeComponentModeFieldset.tsx`).
 */
@Component({
  selector: 'qt-wardrobe-component-mode-fieldset',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <fieldset>
      <legend class="text-sm qt-text-secondary mb-1">{{ legend() }}</legend>
      <div class="space-y-1">
        @for (option of options(); track option.value) {
          <label class="flex items-center gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              [name]="name()"
              class="qt-radio"
              [checked]="value() === option.value"
              (change)="changed.emit(option.value)"
              [disabled]="disabled()"
            />
            <span>{{ option.label }}</span>
          </label>
        }
      </div>
      <p class="qt-text-xs qt-text-secondary mt-1">{{ note() }}</p>
    </fieldset>
  `,
})
export class WardrobeComponentModeFieldset {
  readonly mode = input.required<'move' | 'copy'>();
  readonly value = input.required<ComponentMode>();
  /** What is being carried, e.g. "This outfit bundles 3 components". */
  readonly legend = input.required<string>();
  /** Where the components go, for the footnote. */
  readonly destination = input.required<'wardrobe' | 'folder'>();
  /** Distinguishes the radio group when two dialogs are mounted at once. */
  readonly name = input.required<string>();
  readonly disabled = input(false);

  readonly changed = output<ComponentMode>();

  protected readonly options = computed(() => componentModeOptions(this.mode()));
  protected readonly note = computed(() => COMPONENT_MODE_NOTE[this.destination()]);
}
