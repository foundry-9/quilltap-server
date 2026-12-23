import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { STANDARD_PRONOUNS } from '@/lib/characters/pronoun-presets';
import type { PronounGuidance } from '@/lib/schemas/wardrobe.types';
import { normalizePronounGuidance } from '@/lib/wardrobe/pronoun-guidance';

/**
 * The item editor's Pronoun Guidance field: a checkbox for each standard
 * pronoun set. None ticked offers the piece to everyone; ticking some offers
 * it only to characters with those pronouns, where a list is pronoun-aware.
 * It never stops anyone wearing it by name. The port of
 * `WardrobePronounGuidanceField`
 * (`components/wardrobe/wardrobe-item-editor/WardrobePronounGuidanceField.tsx`).
 */
@Component({
  selector: 'qt-wardrobe-pronoun-guidance-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <fieldset>
      <legend class="qt-label mb-1">Pronoun Guidance</legend>
      <div class="flex flex-wrap gap-x-4 gap-y-1">
        @for (set of pronouns; track set.value.subject) {
          <label class="flex items-center gap-2 text-sm qt-text">
            <input
              type="checkbox"
              [checked]="value().includes(set.value.subject)"
              (change)="toggle(set.value.subject, $any($event.target).checked)"
              class="qt-checkbox"
            />
            {{ set.label }}
          </label>
        }
      </div>
      <p class="mt-1 text-xs qt-text-small">
        For whom is this piece cut? Tick the pronouns of the characters it is meant for, and the wardrobe will tactfully keep it out of everyone else's offerings --- no gentleman need be handed a ball gown he never asked for. Leave every box empty and it is offered to all. Anyone may still wear it if they ask for it by name.
      </p>
    </fieldset>
  `,
})
export class WardrobePronounGuidanceField {
  readonly value = input.required<readonly PronounGuidance[]>();
  readonly changed = output<PronounGuidance[]>();

  protected readonly pronouns = STANDARD_PRONOUNS;

  protected toggle(subject: PronounGuidance, on: boolean): void {
    const next = on ? [...this.value(), subject] : this.value().filter((s) => s !== subject);
    this.changed.emit(normalizePronounGuidance(next));
  }
}
