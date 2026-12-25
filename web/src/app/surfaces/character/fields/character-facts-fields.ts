import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { ageOn, dateStampIn } from '@/lib/characters/birthday';
import type { Pronouns } from '@/lib/ui/character/prose-fields';

import { elementId } from '../element-id';
import type { TextFieldBinding, ValueBinding } from '../field-bindings';
import { PronounsField } from './pronouns-field';

/**
 * The Facts block: name, title, aliases, pronouns and birthday, the short
 * public particulars of a character; the content (the kind picker, the tag
 * editor) goes below them. Presentational: the character page binds it to its
 * autosave, the New Character form (L12) to state of its own.
 */
@Component({
  selector: 'qt-character-facts-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PronounsField],
  host: { class: 'block space-y-5' },
  template: `
    <div>
      <label [attr.for]="id + '-name'" class="block qt-text-label mb-2">Name <span class="qt-text-destructive">*</span></label>
      <input
        #nameField
        type="text"
        [id]="id + '-name'"
        class="qt-input"
        [class.qt-border-destructive]="name().error?.() || name().failed?.()"
        placeholder="What everyone calls them"
        [value]="name().value()"
        [disabled]="disabled()"
        [attr.aria-invalid]="name().error?.() ? true : null"
        [attr.aria-describedby]="name().error?.() ? id + '-name-error' : null"
        (input)="name().change(nameField.value)"
        (blur)="name().commit?.()"
        (keydown.enter)="$event.preventDefault(); name().commit?.()"
      />
      @if (name().error?.(); as reason) {
        <p [id]="id + '-name-error'" class="mt-1 qt-text-small qt-text-destructive" role="alert">{{ reason }}</p>
      }
    </div>

    <div>
      <label [attr.for]="id + '-title'" class="block qt-text-label mb-2">Title</label>
      <input
        #titleField
        type="text"
        [id]="id + '-title'"
        class="qt-input"
        [class.qt-border-destructive]="title().failed?.()"
        placeholder="Your private label for this character — e.g., the protagonist, the rival, the love interest. Not how strangers refer to them."
        [value]="title().value()"
        [disabled]="disabled()"
        (input)="title().change(titleField.value)"
        (blur)="title().commit?.()"
        (keydown.enter)="$event.preventDefault(); title().commit?.()"
      />
    </div>

    <div>
      <span [id]="id + '-aliases'" class="block qt-text-label mb-1">Aliases</span>
      <p class="text-xs qt-text-secondary mb-2">Alternate names this character goes by. Press Enter to add.</p>
      @if (aliases().value().length > 0) {
        <ul class="flex flex-wrap gap-2 mb-2" [attr.aria-labelledby]="id + '-aliases'">
          @for (alias of aliases().value(); track $index) {
            <li class="inline-flex items-center gap-1 rounded-full qt-bg-muted px-3 py-1 text-sm qt-text">
              {{ alias }}
              <button
                type="button"
                class="ml-1 qt-text-secondary hover:qt-text"
                [attr.aria-label]="'Remove alias ' + alias"
                [disabled]="disabled()"
                (click)="removeAlias($index)"
              >×</button>
            </li>
          }
        </ul>
      }
      <input
        #aliasField
        type="text"
        class="qt-input"
        aria-label="Add alias"
        placeholder="Type an alias and press Enter"
        [value]="alias()"
        [disabled]="disabled()"
        (input)="alias.set(aliasField.value)"
        (blur)="addAlias()"
        (keydown.enter)="$event.preventDefault(); addAlias()"
      />
    </div>

    <qt-pronouns-field
      [fieldId]="id + '-pronouns'"
      [pronouns]="pronouns()"
      description="Included in system prompts so the model refers to the character correctly."
      [disabled]="disabled()"
    />

    <div>
      <label [attr.for]="id + '-birthday'" class="block qt-text-label mb-1">Birthday</label>
      <p class="text-xs qt-text-secondary mb-2">
        A real date of birth. Set one and the character's age is reckoned from it — a year older every birthday, with no further fuss — and leads the identity others are given. Leave it empty and their age is whatever the prose says.
      </p>
      <div class="flex items-center gap-3 flex-wrap">
        <input
          #birthdayField
          [id]="id + '-birthday'"
          type="date"
          class="qt-input w-auto"
          [class.qt-border-destructive]="birthday().error?.() || birthday().failed?.()"
          [attr.aria-invalid]="birthday().error?.() ? true : null"
          [attr.aria-describedby]="birthday().error?.() ? id + '-birthday-error' : null"
          [value]="birthday().value() ?? ''"
          [max]="today"
          [disabled]="disabled()"
          (input)="birthday().change(birthdayField.value || null)"
          (blur)="birthday().commit?.()"
        />
        @if (birthday().value()) {
          <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="disabled()" (click)="clearBirthday()">Clear</button>
        }
        @if (age() !== null) {
          <span class="qt-text-small qt-text-secondary" aria-live="polite">{{ age() }} {{ age() === 1 ? 'year' : 'years' }} of age today</span>
        }
      </div>
      @if (birthday().error?.(); as reason) {
        <p [id]="id + '-birthday-error'" class="mt-1 qt-text-small qt-text-destructive" role="alert">{{ reason }}</p>
      }
    </div>

    <ng-content />
  `,
})
export class CharacterFactsFields {
  readonly name = input.required<TextFieldBinding>();
  readonly title = input.required<TextFieldBinding>();
  readonly aliases = input.required<ValueBinding<string[]>>();
  readonly pronouns = input.required<ValueBinding<Pronouns | null>>();
  readonly birthday = input.required<ValueBinding<string | null>>();
  readonly disabled = input(false);

  protected readonly id = elementId('facts');
  /**
   * Today on the browser's calendar, read once: for the age and the picker's
   * upper bound. (The server counts on the instance calendar; the two differ
   * only for the hours around midnight.)
   */
  protected readonly today = dateStampIn(Date.now());
  protected readonly age = computed(() => {
    const born = this.birthday().value();
    return born ? ageOn(born, this.today) : null;
  });
  /** The alias being typed. */
  protected readonly alias = signal('');

  protected addAlias(): void {
    const alias = this.alias().trim();
    if (!alias) return;
    this.alias.set('');
    const aliases = this.aliases();
    if (!aliases.value().some((one) => one.toLowerCase() === alias.toLowerCase())) aliases.change([...aliases.value(), alias]);
  }

  protected removeAlias(index: number): void {
    const aliases = this.aliases();
    aliases.change(aliases.value().filter((_, at) => at !== index));
  }

  protected clearBirthday(): void {
    this.birthday().change(null);
    this.birthday().commit?.();
  }
}
