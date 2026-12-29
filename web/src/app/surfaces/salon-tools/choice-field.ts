import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { ToolFieldChoice, ToolFieldChoices } from '@/lib/tools/operator-form/types';
import {
  COMPACT_SELECT_LIMIT,
  FILTER_FROM,
  SELECT_LIMIT,
  VISIBLE_LIMIT,
  groupOptions,
  matches,
  optionText,
  sameValue,
} from '@/lib/ui/salon/choice-list';

/** What a field now holds (undefined: nothing), and the listed choice that was picked, if one was. */
export interface FieldChange {
  value: unknown;
  picked?: ToolFieldChoice;
}

/**
 * A Run Tool parameter chosen from a list rather than typed. A short closed
 * list of one choice is a select. Anything else is a filter over radio buttons
 * or checkboxes, where the field allows it with what was typed as a choice of
 * its own.
 */
@Component({
  selector: 'qt-choice-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (asSelect()) {
      <select
        #select
        [id]="fieldId()"
        [attr.aria-label]="compact() ? label() : null"
        class="qt-select w-full text-sm"
        [class.qt-select-sm]="compact()"
        (change)="selected(select.value)"
      >
        <option value="" [selected]="chosenIndex() < 0">{{ clearable() ? '— none —' : 'Choose…' }}</option>
        @for (cluster of groups(); track $index) {
          @if (cluster.group) {
            <optgroup [label]="cluster.group">
              @for (entry of cluster.entries; track entry.at) {
                <option [value]="entry.at" [selected]="entry.at === chosenIndex()">{{ textOf(entry.option) }}</option>
              }
            </optgroup>
          } @else {
            @for (entry of cluster.entries; track entry.at) {
              <option [value]="entry.at" [selected]="entry.at === chosenIndex()">{{ textOf(entry.option) }}</option>
            }
          }
        }
      </select>
      @if (note(); as said) {
        <p class="qt-text-xs qt-text-secondary mt-1">{{ said }}</p>
      }
    } @else {
      <div class="space-y-1">
        @if (filtered()) {
          <input
            #box
            [id]="fieldId()"
            type="search"
            class="qt-input qt-input-sm w-full text-sm"
            autocomplete="off"
            [value]="filter()"
            [placeholder]="filterHint()"
            [attr.aria-label]="options().length > 0 ? 'Filter ' + label() : label()"
            (input)="filter.set(box.value)"
            (keydown.enter)="take($event)"
          />
        }

        @if (nothingListed() && !offersTyped()) {
          <p class="qt-text-xs qt-text-secondary italic px-1">{{ choices().emptyNote ?? 'There is nothing to choose from.' }}</p>
        } @else {
          <div
            [id]="filtered() ? null : fieldId()"
            [attr.role]="multiple() ? 'group' : 'radiogroup'"
            [attr.aria-label]="label()"
            class="overflow-y-auto rounded border qt-border-default p-1"
            [class.max-h-32]="compact()"
            [class.max-h-48]="!compact()"
          >
            @if (clearable() && !multiple()) {
              <label [class]="rowClass">
                <input type="radio" class="qt-radio mt-0.5 shrink-0" [name]="group()" [checked]="held().length === 0" (change)="changed.emit({ value: undefined })" />
                <span class="qt-text-secondary">— none —</span>
              </label>
            }
            @for (value of offList(); track value) {
              <label [class]="rowClass">
                <input
                  [type]="multiple() ? 'checkbox' : 'radio'"
                  class="mt-0.5 shrink-0"
                  [class]="multiple() ? 'qt-checkbox' : 'qt-radio'"
                  [name]="group()"
                  [checked]="true"
                  (change)="leaveOff(value)"
                />
                <span class="min-w-0 break-words">{{ value }} <span class="qt-text-xs qt-text-secondary">(typed)</span></span>
              </label>
            }
            @if (offersTyped()) {
              <label [class]="rowClass">
                <input
                  [type]="multiple() ? 'checkbox' : 'radio'"
                  class="mt-0.5 shrink-0"
                  [class]="multiple() ? 'qt-checkbox' : 'qt-radio'"
                  [name]="group()"
                  [checked]="false"
                  [disabled]="full()"
                  (change)="takeTyped()"
                />
                <span class="min-w-0 break-words">Use <span class="font-medium">“{{ typed() }}”</span></span>
              </label>
            }
            @for (option of visible(); track $index) {
              <div>
                <!-- A heading where the group changes from the row above. -->
                @if (option.group && option.group !== visible()[$index - 1]?.group) {
                  <div class="qt-text-xs qt-text-secondary font-semibold px-2 pt-1.5 pb-0.5">{{ option.group }}</div>
                }
                <label [class]="rowClass">
                  <input
                    [type]="multiple() ? 'checkbox' : 'radio'"
                    class="mt-0.5 shrink-0"
                    [class]="multiple() ? 'qt-checkbox' : 'qt-radio'"
                    [name]="group()"
                    [checked]="isHeld(option.value)"
                    [disabled]="full() && !isHeld(option.value)"
                    (change)="choose(option.value, option)"
                  />
                  @if (option.thumbnail) {
                    <img [src]="option.thumbnail" alt="" loading="lazy" class="w-10 h-10 rounded object-cover shrink-0" />
                  }
                  <span class="min-w-0">
                    <span class="block qt-text break-words">{{ option.label }}</span>
                    @if (option.detail) {
                      <span class="block qt-text-xs qt-text-secondary break-words">{{ option.detail }}</span>
                    }
                  </span>
                </label>
              </div>
            }
            @if (matching().length === 0 && options().length > 0 && !offersTyped()) {
              <p class="qt-text-xs qt-text-secondary italic px-2 py-1">Nothing on the list matches.</p>
            }
            @if (matching().length > visible().length) {
              <p class="qt-text-xs qt-text-secondary italic px-2 py-1">
                {{ matching().length - visible().length }} more — type in the filter to narrow the list.
              </p>
            }
          </div>
        }

        @if (multiple() && held().length > 0) {
          <p class="qt-text-xs qt-text-secondary px-1">
            {{ held().length }} chosen{{ maxItems() !== undefined ? ' (at most ' + maxItems() + ')' : '' }}
          </p>
        }
        @if (note(); as said) {
          <p class="qt-text-xs qt-text-secondary px-1">{{ said }}</p>
        }
      </div>
    }
  `,
})
export class ChoiceField {
  /** Unique within the page; a `<label for>` may point at it. */
  readonly fieldId = input.required<string>();
  readonly label = input.required<string>();
  readonly choices = input.required<ToolFieldChoices>();
  /** Several may be chosen; the value is then a list. */
  readonly multiple = input(false);
  readonly value = input<unknown>();
  /** Offer "none" where one is chosen. */
  readonly clearable = input(false);
  /** Inside a row of a list. */
  readonly compact = input(false);
  readonly maxItems = input<number>();
  readonly changed = output<FieldChange>();

  protected readonly rowClass = 'flex items-start gap-2 px-2 py-1 rounded cursor-pointer hover:qt-bg-muted text-sm';
  protected readonly textOf = optionText;
  protected readonly filter = signal('');

  protected readonly options = computed(() => this.choices().options);
  protected readonly held = computed<unknown[]>(() => {
    const value = this.value();
    if (this.multiple()) return Array.isArray(value) ? value : [];
    return value === undefined || value === null || value === '' ? [] : [value];
  });
  /** Chosen but not on the list: typed by hand, or something the list no longer holds. */
  protected readonly offList = computed(() =>
    this.held().filter((value) => !this.options().some((option) => sameValue(option.value, value))),
  );
  protected readonly typed = computed(() => this.filter().trim());
  protected readonly matching = computed(() => {
    const term = this.typed().toLowerCase();
    return term ? this.options().filter((option) => matches(option, term)) : this.options();
  });
  protected readonly visible = computed(() => this.matching().slice(0, VISIBLE_LIMIT));
  protected readonly offersTyped = computed(() => {
    const typed = this.typed();
    return (
      this.choices().allowCustom &&
      typed.length > 0 &&
      !this.options().some((option) => sameValue(option.value, typed) || option.label.toLowerCase() === typed.toLowerCase()) &&
      !this.isHeld(typed)
    );
  });
  protected readonly full = computed(() => {
    const most = this.maxItems();
    return this.multiple() && most !== undefined && this.held().length >= most;
  });
  protected readonly note = computed(() => {
    const { truncated, allowCustom, unreadNote } = this.choices();
    const said = [
      truncated ? `Only the first ${this.options().length} are listed.${allowCustom ? ' Type a value to use one that is not shown.' : ''}` : null,
      // An empty list says it in place of the choices.
      unreadNote && this.options().length > 0 ? unreadNote : null,
    ].filter(Boolean);
    return said.length > 0 ? said.join(' ') : null;
  });
  protected readonly asSelect = computed(
    () =>
      !this.multiple() &&
      !this.choices().allowCustom &&
      !this.options().some((option) => !!option.thumbnail) &&
      this.options().length > 0 &&
      this.options().length <= (this.compact() ? COMPACT_SELECT_LIMIT : SELECT_LIMIT) &&
      this.offList().length === 0,
  );
  protected readonly groups = computed(() => groupOptions(this.options()));
  protected readonly chosenIndex = computed(() => this.options().findIndex((option) => this.isHeld(option.value)));
  protected readonly filtered = computed(() => this.choices().allowCustom || this.options().length >= FILTER_FROM);
  protected readonly filterHint = computed(() =>
    !this.choices().allowCustom
      ? 'Filter the list…'
      : this.options().length > 0
        ? 'Filter the list, or type a value of your own…'
        : 'Type a value…',
  );
  protected readonly nothingListed = computed(() => this.options().length === 0 && this.offList().length === 0);

  /** The marks of one field are a group of their own. */
  protected readonly group = computed(() => `${this.fieldId()}-choice`);

  protected isHeld(value: unknown): boolean {
    return this.held().some((held) => sameValue(held, value));
  }

  /** One of several that is not on the list can be let go; a single one stays until another is chosen. */
  protected leaveOff(value: unknown): void {
    if (this.multiple()) this.choose(value);
  }

  protected takeTyped(): void {
    this.choose(this.typed());
    this.filter.set('');
  }

  protected selected(index: string): void {
    const option = index === '' ? undefined : this.options()[Number(index)];
    this.changed.emit({ value: option?.value, picked: option });
  }

  /** Enter takes what was typed, or the one match, rather than submitting anything. */
  protected take(event: Event): void {
    event.preventDefault();
    const [only, ...others] = this.matching();
    if (only && others.length === 0 && !this.isHeld(only.value)) {
      if (!this.full()) this.choose(only.value, only);
      this.filter.set('');
    } else if (this.offersTyped() && !this.full()) {
      this.takeTyped();
    }
  }

  protected choose(value: unknown, picked?: ToolFieldChoice): void {
    if (!this.multiple()) {
      this.changed.emit({ value, picked });
      return;
    }
    const held = this.held();
    const next = this.isHeld(value) ? held.filter((one) => !sameValue(one, value)) : [...held, value];
    this.changed.emit({ value: next.length > 0 ? next : undefined, picked });
  }
}
