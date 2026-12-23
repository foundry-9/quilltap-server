import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { CharacterKind } from '@/lib/characters/kind';

const KIND_OPTIONS: ReadonlyArray<{ value: CharacterKind; label: string; hint: string }> = [
  {
    value: 'roleplay',
    label: 'Roleplay character',
    hint: 'a person in the story, with stakes of their own, who feels what happens and acts on it',
  },
  {
    value: 'assistant',
    label: 'Assistant',
    hint: 'a capable aide whose business is doing work for you: research, drafting, keeping the books',
  },
];

let nextPickerId = 0;

/**
 * How a character is performed: a person inside a story (roleplay, the
 * default) or an aide who does work (assistant). The port of
 * `CharacterKindPicker` (`components/characters/CharacterKindPicker.tsx`).
 * Presentational: the owner keeps the value. The character page's Facts card
 * and the New Character form draw it.
 *
 * @example
 * <qt-character-kind-picker [kind]="kind()" (changed)="kind.set($event)" />
 */
@Component({
  selector: 'qt-character-kind-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="qt-card" data-testid="character-kind">
      <fieldset [disabled]="disabled()" [attr.aria-describedby]="hintId">
        <legend class="qt-text-label flex items-center gap-3">Kind of character</legend>
        <p [id]="hintId" class="qt-text-small qt-text-secondary mt-0.5 mb-2">
          Whether this character is a player in the drama or a member of the staff. It decides how they are directed when the curtain is up.
        </p>
        <div class="flex flex-col gap-1">
          @for (option of options; track option.value) {
            <label class="flex items-center gap-2 text-sm" [class]="disabled() ? 'cursor-not-allowed qt-text-muted' : 'cursor-pointer'">
              <input
                type="radio"
                class="qt-radio"
                [name]="groupName"
                [value]="option.value"
                [checked]="kind() === option.value"
                [disabled]="disabled()"
                (change)="changed.emit(option.value)"
              />
              <span>{{ option.label }}<span class="qt-text-xs qt-text-secondary"> — {{ option.hint }}</span></span>
            </label>
          }
        </div>
      </fieldset>
    </div>
  `,
})
export class CharacterKindPicker {
  readonly kind = input.required<CharacterKind>();
  readonly disabled = input(false);
  readonly changed = output<CharacterKind>();

  protected readonly options = KIND_OPTIONS;
  /** One group per picker: two tabs' groups sharing a name would act as one. */
  protected readonly groupName = `qt-character-kind-${++nextPickerId}`;
  protected readonly hintId = `${this.groupName}-hint`;
}
