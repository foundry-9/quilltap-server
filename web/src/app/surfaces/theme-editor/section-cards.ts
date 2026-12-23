import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { THEME_CHOICES, type TokenDef } from '@/lib/themes/engine/client';
import { setChoice, tokenRowDomId, type SectionView } from '@/lib/themes/editor-model';

import { mintId, openOf } from './dom';
import { DraftEditing } from './editing';
import { LazyRow } from './lazy-row';
import { TokenRow } from './token-row';

/** The id of the list item that holds a token's row, mounted or not. */
export const tokenRowSlotId = (name: string): string => `${tokenRowDomId(name)}-slot`;

/** A section's rows, each mounted only near the viewport. The port of `RowList` (`components/theme-editor/DraftEditor.tsx`). */
@Component({
  selector: 'qt-token-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LazyRow, TokenRow],
  host: { class: 'block' },
  template: `
    <ul class="px-4 pb-2" [attr.aria-label]="label()">
      @for (token of tokens(); track token.name) {
        <li qtLazyRow #row="qtLazyRow" [id]="slotId(token.name)" [estimate]="token.type === 'color' ? 190 : 150">
          @if (row.near()) {
            <qt-token-row [token]="token" />
          }
        </li>
      }
    </ul>
  `,
})
export class TokenList {
  readonly tokens = input.required<readonly TokenDef[]>();
  readonly label = input.required<string>();
  protected readonly slotId = tokenRowSlotId;
}

/**
 * One registry group: its rows, then its advanced rows behind a disclosure.
 * Nothing is mounted while closed. The port of `SectionCard`.
 */
@Component({
  selector: 'qt-token-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TokenList],
  host: { class: 'block' },
  template: `
    @let view = section();
    <details [id]="domId()" class="qt-card scroll-mt-4" [open]="isOpen()" (toggle)="onToggle(openOf($event))">
      <summary class="p-4 cursor-pointer">
        <span class="qt-heading-4">{{ view.label }}</span>
        <span class="qt-text-xs qt-text-muted ml-2">{{ count() }} {{ count() === 1 ? 'token' : 'tokens' }}{{ view.changed > 0 ? ', ' + view.changed + ' set by this theme' : '' }}</span>
        @if (view.description) {
          <p class="qt-text-xs qt-text-secondary mt-1">{{ view.description }}</p>
        }
      </summary>
      @if (isOpen()) {
        @if (view.rows.length > 0) {
          <qt-token-list [tokens]="view.rows" [label]="view.label" />
        }
        @if (view.advanced.length > 0) {
          <details class="mx-4 mb-4 border-t qt-border-default" [open]="isAdvancedOpen()" (toggle)="onAdvancedToggle(openOf($event))">
            <summary class="py-3 cursor-pointer qt-text-small font-medium">Advanced <span class="qt-text-xs qt-text-muted">({{ view.advanced.length }} rarely set)</span></summary>
            @if (isAdvancedOpen()) {
              <qt-token-list [tokens]="view.advanced" [label]="view.label + ', advanced'" />
            }
          </details>
        }
      }
    </details>
  `,
})
export class TokenSection {
  readonly section = input.required<SectionView>();
  readonly domId = input.required<string>();
  readonly open = input.required<boolean>();
  readonly advancedOpen = input.required<boolean>();
  readonly toggled = output<boolean>();
  readonly advancedToggled = output<boolean>();

  protected readonly openOf = openOf;
  // A search holds a section open, whatever the author left it.
  protected readonly isOpen = computed(() => this.section().forced || this.open());
  protected readonly isAdvancedOpen = computed(() => this.section().forced || this.advancedOpen());
  protected readonly count = computed(() => this.section().rows.length + this.section().advanced.length);

  protected onToggle(open: boolean): void {
    if (!this.section().forced && open !== this.open()) this.toggled.emit(open);
  }

  protected onAdvancedToggle(open: boolean): void {
    if (!this.section().forced && open !== this.advancedOpen()) this.advancedToggled.emit(open);
  }
}

/** The registry's choices, each a group of radio buttons. The port of `ChoicesCard`. */
@Component({
  selector: 'qt-choices-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section class="qt-card p-4 space-y-3" [attr.aria-labelledby]="uid + '-heading'">
      <h3 [id]="uid + '-heading'" class="qt-heading-4">Choices</h3>
      @for (choice of choices(); track choice.name) {
        <fieldset [attr.aria-describedby]="uid + '-' + choice.name + '-help'">
          <legend class="font-medium qt-text">{{ choice.label }}</legend>
          <p [id]="uid + '-' + choice.name + '-help'" class="qt-text-xs qt-text-secondary">{{ choice.description }}</p>
          <div class="flex gap-4 flex-wrap mt-1">
            @for (option of choice.options; track option) {
              <label class="qt-text-small flex items-center gap-1">
                <input type="radio" [name]="uid + '-' + choice.name" [value]="option" [checked]="choice.value === option" (change)="choose(choice.name, option)" />
                {{ option }}
                @if (option === choice.default) {
                  <span class="qt-text-xs qt-text-muted">(the house default)</span>
                }
              </label>
            }
          </div>
        </fieldset>
      }
    </section>
  `,
})
export class ChoicesCard {
  private readonly editing = inject(DraftEditing);
  protected readonly uid = mintId('choices');
  protected readonly choices = computed(() => {
    const chosen = this.editing.tokens().choices;
    return THEME_CHOICES.map((choice) => ({ ...choice, value: chosen[choice.name] ?? choice.default }));
  });

  protected choose(choice: string, option: string): void {
    this.editing.edit(`choice:${choice}`, (s) => setChoice(s.tokens, choice, option));
  }
}
