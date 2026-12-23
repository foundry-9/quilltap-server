import { ChangeDetectionStrategy, Component, computed, effect, input, output, untracked } from '@angular/core';

import type { ToolFormChoices } from '@/lib/tools/operator-form/types';
import { fieldKindOf, isEmptyValue, normalizeProperty, type ObjectSchema } from '@/lib/ui/salon/run-tool-schema';

import type { FieldChange } from './choice-field';
import { SchemaField, withValue } from './schema-field';

/** Optional fields beyond this many are tucked away when required ones lead. */
const OPTIONAL_INLINE_LIMIT = 4;

let nextFormId = 0;

/**
 * A tool's parameters as a form, drawn from its JSON Schema: the port of
 * `JsonSchemaForm` (`components/chat/JsonSchemaForm.tsx`). Required fields come
 * first; an optional one left empty is not sent. The caller holds the values,
 * and asks `isObjectValid` and `buildArguments`
 * (`lib/ui/salon/run-tool-schema.ts`) whether they will do and what they send.
 */
@Component({
  selector: 'qt-schema-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SchemaField],
  host: { class: 'block space-y-1' },
  template: `
    @for (key of requiredKeys(); track key) {
      <qt-schema-field
        [fieldId]="id + '-' + key" [name]="key" [path]="key" [property]="schema().properties[key]" [required]="true"
        [value]="values()[key]" [choices]="choices()" [pending]="pending()" [labels]="labels()" (changed)="set(key, $event)"
      />
    }
    @if (tucked()) {
      <details class="border-t qt-border pt-2">
        <summary class="text-sm qt-text-secondary cursor-pointer select-none mb-2">Optional ({{ optionalKeys().length }}){{ inUse() > 0 ? ' — ' + inUse() + ' set' : '' }}</summary>
        @for (key of optionalKeys(); track key) {
          <qt-schema-field
            [fieldId]="id + '-' + key" [name]="key" [path]="key" [property]="schema().properties[key]"
            [value]="values()[key]" [choices]="choices()" [pending]="pending()" [labels]="labels()" (changed)="set(key, $event)"
          />
        }
      </details>
    } @else {
      @for (key of optionalKeys(); track key) {
        <qt-schema-field
          [fieldId]="id + '-' + key" [name]="key" [path]="key" [property]="schema().properties[key]"
          [value]="values()[key]" [choices]="choices()" [pending]="pending()" [labels]="labels()" (changed)="set(key, $event)"
        />
      }
    }
  `,
})
export class SchemaForm {
  readonly schema = input.required<ObjectSchema>();
  readonly values = input.required<Readonly<Record<string, unknown>>>();
  /** The lists the server resolved for this tool's fields, by path. */
  readonly choices = input<ToolFormChoices>();
  /** Paths whose lists are on their way: drawn as "gathering", not as a box to type in. */
  readonly pending = input<ReadonlySet<string>>();
  /** Plainer names for terse parameters, by path. */
  readonly labels = input<Readonly<Record<string, string>>>();
  readonly changed = output<Record<string, unknown>>();

  protected readonly id = `qt-schema-form-${++nextFormId}`;
  private readonly required = computed(() => new Set(this.schema().required ?? []));
  private readonly keys = computed(() => Object.keys(this.schema().properties));
  protected readonly requiredKeys = computed(() => this.keys().filter((key) => this.required().has(key)));
  protected readonly optionalKeys = computed(() => this.keys().filter((key) => !this.required().has(key)));
  protected readonly tucked = computed(() => this.requiredKeys().length > 0 && this.optionalKeys().length > OPTIONAL_INLINE_LIMIT);
  protected readonly inUse = computed(() => this.optionalKeys().filter((key) => !isEmptyValue(this.values()[key])).length);

  constructor() {
    // Before anything is typed, a required yes or no reads as "no", and a
    // required list of rows starts with one.
    effect(() => {
      const values = this.values();
      const seeded: Record<string, unknown> = {};
      for (const key of this.requiredKeys()) {
        if (values[key] !== undefined) continue;
        const property = normalizeProperty(this.schema().properties[key]);
        const kind = fieldKindOf(property);
        if (kind === 'boolean') seeded[key] = false;
        else if (kind === 'rows' && (property.minItems ?? 0) > 0) seeded[key] = [{}];
      }
      if (Object.keys(seeded).length > 0) untracked(() => this.changed.emit({ ...values, ...seeded }));
    });
  }

  protected set(key: string, { value, picked }: FieldChange): void {
    this.changed.emit(withValue({ ...this.values(), ...picked?.fill }, key, value));
  }
}
