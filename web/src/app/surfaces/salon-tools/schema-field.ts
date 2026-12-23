import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { rowFieldPath, type ToolFieldChoices, type ToolFormChoices } from '@/lib/tools/operator-form/types';
import {
  fieldKindOf,
  humanizeKey,
  innerPaths,
  innerRecord,
  normalizeProperty,
  type SchemaProperty,
} from '@/lib/ui/salon/run-tool-schema';
import { truncateText } from '@/lib/utils/truncate-text';

import { ShownValue } from '../../ui/shown-value';
import { ChoiceField, type FieldChange } from './choice-field';
import { TextListField } from './text-list-field';
import { VariantsField } from './variants-field';

const DESCRIPTION_CLAMP = 220;

type Values = Readonly<Record<string, unknown>>;

/** `values` with one more set, or taken out when it is undefined. */
export function withValue(values: Values, name: string, value: unknown): Record<string, unknown> {
  const next = { ...values };
  if (value === undefined) delete next[name];
  else next[name] = value;
  return next;
}

/**
 * One parameter: its name, what it is for, and its control. Which control is
 * the shared model's to say (`lib/ui/salon/run-tool-schema.ts`). A list of
 * objects and an object draw fields of their own with this same component.
 * The port of `Field` and `Control` in `components/chat/JsonSchemaForm.tsx`.
 */
@Component({
  selector: 'qt-schema-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChoiceField, ShownValue, TextListField, VariantsField],
  host: { class: 'contents' },
  template: `
    <div [class]="nested() ? 'mb-2' : 'mb-4'" [attr.data-field]="path()">
      <div class="flex items-baseline justify-between gap-2 mb-1">
        <label [id]="fieldId() + '-label'" [attr.for]="fieldId()" class="font-medium qt-text" [class.text-xs]="nested()" [class.text-sm]="!nested()">{{ label() }}@if (required()) {<span class="qt-text-destructive ml-0.5" aria-hidden="true">*</span><span class="sr-only"> (required)</span>}</label>
        @if (label().toLowerCase() !== name().toLowerCase()) {
          <code class="qt-text-xs qt-text-secondary font-mono shrink-0" title="The parameter's own name">{{ name() }}</code>
        }
      </div>
      @if (prop().description; as words) {
        <p class="text-xs qt-text-secondary mb-1.5 whitespace-pre-line">{{ shorten(words) }}@if (words.length > clamp) {<button type="button" class="ml-1 underline qt-text-secondary" [attr.aria-expanded]="whole()" (click)="whole.set(!whole())">{{ whole() ? 'less' : 'more' }}</button>}</p>
      }

      @if (gathering()) {
        <p [id]="fieldId()" role="status" class="qt-text-xs qt-text-secondary italic">Gathering the choices…</p>
      } @else if (offered(); as list) {
        <qt-choice-field
          [fieldId]="fieldId()"
          [label]="label()"
          [choices]="list"
          [multiple]="prop().type === 'array'"
          [value]="value()"
          [clearable]="!required() || prop().nullable"
          [compact]="nested()"
          [maxItems]="prop().maxItems"
          (changed)="chosen($event)"
        />
      } @else {
        @switch (kind()) {
          @case ('enum') {
            <select #select [id]="fieldId()" [attr.aria-labelledby]="fieldId() + '-label'" class="qt-select w-full text-sm" [class.qt-select-sm]="nested()" (change)="pick(select.value)">
              <option value="" [selected]="shown() === ''">{{ required() ? 'Select...' : '— not set —' }}</option>
              @for (option of prop().enum ?? []; track option) {
                <option [value]="option" [selected]="shown() === '' + option">{{ option }}</option>
              }
            </select>
          }
          @case ('boolean') {
            <!-- A required yes or no is a tick; an optional one keeps "not set" as an answer. -->
            @if (required()) {
              <label class="flex items-center gap-2 text-sm qt-text">
                <input #tick type="checkbox" [id]="fieldId()" class="qt-checkbox" [checked]="!!value()" (change)="say(tick.checked)" />
                <span>Enabled</span>
              </label>
            } @else {
              <select #choice [id]="fieldId()" [attr.aria-labelledby]="fieldId() + '-label'" class="qt-select w-full text-sm" [class.qt-select-sm]="nested()" (change)="say(choice.value === '' ? undefined : choice.value === 'true')">
                <option value="" [selected]="value() !== true && value() !== false">— not set —</option>
                <option value="true" [selected]="value() === true">Yes</option>
                <option value="false" [selected]="value() === false">No</option>
              </select>
            }
          }
          @case ('number') {
            <input
              #number
              type="number"
              [id]="fieldId()"
              [attr.aria-labelledby]="fieldId() + '-label'"
              class="qt-input w-full text-sm"
              [class.qt-input-sm]="nested()"
              [qtShownValue]="shown()"
              [attr.min]="prop().minimum"
              [attr.max]="prop().maximum"
              [attr.step]="prop().type === 'integer' ? 1 : 'any'"
              [attr.placeholder]="standing()"
              (input)="count(number.value)"
            />
          }
          @case ('variants') {
            <qt-variants-field [fieldId]="fieldId()" [label]="label()" [variants]="prop().variants ?? []" [value]="value()" (changed)="say($event)" />
          }
          @case ('enumList') {
            <qt-choice-field
              [fieldId]="fieldId()"
              [label]="label()"
              [choices]="listed()"
              [multiple]="true"
              [value]="value()"
              [compact]="nested()"
              [maxItems]="prop().maxItems"
              (changed)="say($event.value)"
            />
          }
          @case ('textList') {
            <qt-chip-list-field [fieldId]="fieldId()" [label]="label()" [prop]="prop()" [value]="value()" (changed)="say($event)" />
          }
          @case ('rows') {
            <div class="space-y-2" [id]="fieldId()" role="group" [attr.aria-label]="label()">
              @for (row of rows(); track $index; let at = $index) {
                <fieldset class="rounded border qt-border-default p-2">
                  <legend class="px-1 qt-text-xs qt-text-secondary">{{ label() }} {{ at + 1 }}</legend>
                  @for (key of innerKeys(); track key) {
                    <qt-schema-field
                      [fieldId]="fieldId() + '-' + at + '-' + key"
                      [name]="key"
                      [path]="key"
                      [property]="inner().properties![key]"
                      [required]="innerRequired().has(key)"
                      [value]="row[key]"
                      [choices]="innerChoices()"
                      [pending]="innerPending()"
                      [labels]="innerLabels()"
                      [nested]="true"
                      (changed)="setInRow(at, key, $event.value)"
                    />
                  }
                  <div class="flex justify-end">
                    <button type="button" class="qt-button-ghost qt-button-sm" [attr.aria-label]="'Remove ' + label() + ' ' + (at + 1)" [disabled]="rows().length <= (prop().minItems ?? 0)" (click)="removeRow(at)">Remove</button>
                  </div>
                </fieldset>
              }
              <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="rowsFull()" (click)="addRow()">+ Add another</button>
            </div>
          }
          @case ('group') {
            <div class="rounded border qt-border-default p-2" [id]="fieldId()">
              @for (key of innerKeys(); track key) {
                <qt-schema-field
                  [fieldId]="fieldId() + '-' + key"
                  [name]="key"
                  [path]="key"
                  [property]="inner().properties![key]"
                  [required]="innerRequired().has(key)"
                  [value]="group()[key]"
                  [choices]="innerChoices()"
                  [pending]="innerPending()"
                  [labels]="innerLabels()"
                  [nested]="true"
                  (changed)="setInGroup(key, $event.value)"
                />
              }
            </div>
          }
          @case ('json') {
            <textarea #json [id]="fieldId()" [attr.aria-labelledby]="fieldId() + '-label'" rows="4" class="qt-input w-full text-sm font-mono" placeholder="Enter valid JSON..." [qtShownValue]="asText()" (input)="read(json.value)"></textarea>
          }
          @case ('longText') {
            <textarea
              #long
              [id]="fieldId()"
              [attr.aria-labelledby]="fieldId() + '-label'"
              class="qt-input w-full text-sm"
              [rows]="nested() ? 2 : 3"
              [attr.maxlength]="prop().maxLength"
              [attr.placeholder]="standing()"
              [value]="asText()"
              (input)="say(long.value === '' ? undefined : long.value)"
            ></textarea>
          }
          @default {
            <input
              #text
              type="text"
              [id]="fieldId()"
              [attr.aria-labelledby]="fieldId() + '-label'"
              class="qt-input w-full text-sm"
              [class.qt-input-sm]="nested()"
              [attr.maxlength]="prop().maxLength"
              [attr.placeholder]="standing()"
              [value]="shown()"
              (input)="say(text.value === '' ? undefined : text.value)"
            />
          }
        }
      }
    </div>
  `,
})
export class SchemaField {
  readonly fieldId = input.required<string>();
  /** The parameter's own name. */
  readonly name = input.required<string>();
  /** Where it sits in the form, for looking up its choices. */
  readonly path = input.required<string>();
  readonly property = input.required<SchemaProperty>();
  readonly required = input(false);
  readonly value = input<unknown>();
  readonly choices = input<ToolFormChoices>();
  /** Paths whose choices have not come yet. */
  readonly pending = input<ReadonlySet<string>>();
  /** Plainer names, by path. */
  readonly labels = input<Readonly<Record<string, string>>>();
  /** Inside a row or a group: smaller. */
  readonly nested = input(false);
  readonly changed = output<FieldChange>();

  protected readonly clamp = DESCRIPTION_CLAMP;
  protected readonly whole = signal(false);

  protected readonly prop = computed(() => normalizeProperty(this.property()));
  protected readonly kind = computed(() => fieldKindOf(this.prop()));
  private readonly compound = computed(() => this.kind() === 'rows' || this.kind() === 'group');
  protected readonly label = computed(() => this.labels()?.[this.path()] ?? humanizeKey(this.name()));
  protected readonly offered = computed(() => (this.compound() ? undefined : this.choices()?.[this.path()]));
  protected readonly gathering = computed(() => !this.compound() && !this.offered() && !!this.pending()?.has(this.path()));

  protected readonly shown = computed(() => String(this.value() ?? ''));
  protected readonly asText = computed(() => {
    const value = this.value() ?? '';
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  });
  protected readonly standing = computed(() => (this.prop().default !== undefined ? `Default: ${String(this.prop().default)}` : null));
  protected readonly listed = computed<ToolFieldChoices>(() => ({
    options: (normalizeProperty(this.prop().items ?? {}).enum ?? []).map((option) => ({ value: option, label: String(option) })),
    allowCustom: false,
  }));

  // --- rows and groups: the fields inside, found by their own names --------------------

  protected readonly rows = computed(() => (Array.isArray(this.value()) ? (this.value() as Record<string, unknown>[]) : []));
  protected readonly rowsFull = computed(() => {
    const most = this.prop().maxItems;
    return most !== undefined && this.rows().length >= most;
  });
  protected readonly group = computed<Values>(() => {
    const value = this.value();
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Values) : {};
  });
  protected readonly inner = computed(() => (this.kind() === 'rows' ? normalizeProperty(this.prop().items ?? {}) : this.prop()));
  protected readonly innerKeys = computed(() => Object.keys(this.inner().properties ?? {}));
  protected readonly innerRequired = computed(() => new Set(this.inner().required ?? []));
  private readonly innerPath = computed(() => {
    const path = this.path();
    return this.kind() === 'rows' ? (field: string) => rowFieldPath(path, field) : (field: string) => `${path}.${field}`;
  });
  protected readonly innerChoices = computed(() => innerRecord(this.innerKeys(), this.innerPath(), this.choices()));
  protected readonly innerLabels = computed(() => innerRecord(this.innerKeys(), this.innerPath(), this.labels()));
  protected readonly innerPending = computed(() => innerPaths(this.innerKeys(), this.innerPath(), this.pending()));

  protected shorten(words: string): string {
    return words.length > DESCRIPTION_CLAMP && !this.whole() ? truncateText(words, DESCRIPTION_CLAMP, { trimEnd: true }) : words;
  }

  protected say(value: unknown): void {
    this.changed.emit({ value });
  }

  /** A listed choice; one typed by hand comes as text, and a number field wants the number. */
  protected chosen({ value, picked }: FieldChange): void {
    if (this.kind() === 'number' && typeof value === 'string') {
      const number = Number(value);
      this.changed.emit({ value: value.trim() !== '' && Number.isFinite(number) ? number : undefined, picked });
    } else {
      this.changed.emit({ value, picked });
    }
  }

  protected pick(chosen: string): void {
    this.say((this.prop().enum ?? []).find((option) => String(option) === chosen));
  }

  protected count(text: string): void {
    this.say(text === '' ? undefined : this.prop().type === 'integer' ? parseInt(text, 10) : parseFloat(text));
  }

  /** JSON, kept as text until it parses; the model reads a text here as not valid yet. */
  protected read(raw: string): void {
    if (raw.trim() === '') {
      this.say(undefined);
      return;
    }
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // Still being typed.
    }
    this.say(value);
  }

  protected setInRow(at: number, key: string, value: unknown): void {
    this.say(this.rows().map((row, index) => (index === at ? withValue(row, key, value) : row)));
  }

  protected addRow(): void {
    this.say([...this.rows(), {}]);
  }

  protected removeRow(at: number): void {
    const next = this.rows().filter((_, index) => index !== at);
    this.say(next.length > 0 ? next : undefined);
  }

  protected setInGroup(key: string, value: unknown): void {
    const next = withValue(this.group(), key, value);
    this.say(Object.keys(next).length > 0 ? next : undefined);
  }
}
