import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, input, output, viewChild } from '@angular/core';
import type { ProviderOptionField, ProviderOptionsSchema } from '@quilltap/plugin-sdk';

import { fieldValue, multiEnumChoices, shouldRenderField, toInputString } from '@/lib/ui/provider-options';

import { mintDialogId } from './dialog-focus';

/** A parameter the panel changed; `undefined` unsets it. */
export interface ProviderOptionChange {
  key: string;
  value: unknown;
}

const NO_MODELS: string[] = [];

/** A number option: the box owns its own text while it is being edited. */
@Component({
  selector: 'qt-provider-number-option',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @let option = field();
    <label [attr.for]="controlId()" class="qt-text-label-xs">{{ option.label }}</label>
    <!-- An empty box means "unset", so the default shows through as the
         placeholder: the only way to see that "leave blank for the default"
         has been reached. -->
    <input
      #box
      [id]="controlId()"
      type="number"
      class="qt-input text-sm"
      [attr.placeholder]="option.default === undefined ? null : defaultText()"
      (input)="typed(box.value)"
    />
    @if (option.helpText) {
      <p class="qt-text-xs mt-1">{{ option.helpText }}</p>
    }
  `,
})
export class ProviderNumberOption {
  /** The box's id, which its label names. */
  readonly controlId = input.required<string>();
  readonly field = input.required<ProviderOptionField>();
  readonly value = input<unknown>();
  readonly changed = output<unknown>();

  protected readonly defaultText = computed(() => toInputString(this.field().default));
  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');

  /**
   * The value the box was last reconciled against. A half-typed number is not
   * a value the parameters can hold (`1.` and `-` both read as ''), so a box
   * redrawn from what the host stored would fight the person typing (bug 72).
   * What is typed here is noted first, so its own echo is never mistaken for
   * the parameter changing underneath; anything else moving the value (another
   * profile, another schema) writes the box again.
   */
  private syncedFrom: string | null = null;

  constructor() {
    effect(() => {
      const incoming = toInputString(this.value());
      const box = this.box().nativeElement;
      if (incoming === this.syncedFrom) return;
      this.syncedFrom = incoming;
      if (box.value !== incoming) box.value = incoming;
    });
  }

  protected typed(raw: string): void {
    const parsed = Number(raw);
    const next = raw === '' ? undefined : Number.isNaN(parsed) ? raw : parsed;
    this.syncedFrom = toInputString(next);
    this.changed.emit(next);
  }
}

/** A many-of-a-list option: its choices as boxes, up to the field's `max`. */
@Component({
  selector: 'qt-provider-multi-option',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @let option = field();
    <!-- The caption is not a label, which would name no control; each box is named by its own. -->
    <span class="block qt-text-label">{{ option.label }}</span>
    <div class="space-y-1 max-h-32 overflow-y-auto border qt-border-default rounded p-2 qt-bg-default mt-1">
      @for (choice of choices(); track choice.value) {
        @let isSelected = selected().includes(choice.value);
        @let isDisabled = !isSelected && selected().length >= max();
        <label
          class="flex items-center gap-2 p-1 rounded"
          [class]="isDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:qt-bg-muted'"
        >
          <input
            #tick
            type="checkbox"
            class="qt-checkbox"
            [checked]="isSelected"
            [disabled]="isDisabled"
            (change)="toggle(choice.value, tick.checked)"
          />
          <span class="qt-text-xs qt-text truncate">{{ choice.label }}</span>
        </label>
      }
    </div>
    @if (option.helpText) {
      <p class="qt-text-xs mt-1">{{ option.helpText }}</p>
    }
  `,
})
export class ProviderMultiOption {
  readonly field = input.required<ProviderOptionField>();
  readonly value = input<unknown>();
  readonly choices = input.required<{ value: string; label: string }[]>();
  readonly changed = output<string[]>();

  protected readonly max = computed(() => this.field().max ?? Infinity);
  protected readonly selected = computed(() => {
    const value = this.value();
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  });

  protected toggle(value: string, on: boolean): void {
    const selected = this.selected();
    if (on && selected.length < this.max()) this.changed.emit([...selected, value]);
    else if (!on) this.changed.emit(selected.filter((entry) => entry !== value));
  }
}

/**
 * A provider plugin's options, drawn from the schema the plugin declares, for
 * the connection and image profile editors and the image generator.
 *
 * It reads each value from the flat `parameters` record (the JSON a profile
 * stores and hands back to the plugin) and reports a change; the caller holds
 * the record. A field is left out when its plugin does not name the model
 * (`appliesToModels`) or its `showIf` sibling says no.
 *
 * @example
 * <qt-provider-options-panel [schema]="schema()" [parameters]="parameters()" [modelName]="model()" (parameterSet)="set($event)" />
 */
@Component({
  selector: 'qt-provider-options-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderMultiOption, ProviderNumberOption],
  host: { class: 'block' },
  template: `
    @if (groups().length > 0) {
      <div class="space-y-4">
        @for (group of groups(); track $index) {
          <div class="qt-settings-shell">
            @if (group.title) {
              <h4 class="qt-settings-section-heading mb-3">{{ group.title }}</h4>
            }
            <div class="space-y-3">
              @for (entry of group.fields; track entry.field.key) {
                @let field = entry.field;
                @let id = panelId + '-pof-' + field.key;
                @switch (field.type) {
                  @case ('boolean') {
                    <div class="flex items-start gap-2">
                      <input
                        #tick
                        type="checkbox"
                        [id]="id"
                        class="qt-checkbox mt-0.5"
                        [checked]="entry.value === true"
                        (change)="set(field, tick.checked)"
                      />
                      <div class="flex flex-col gap-1">
                        <label [attr.for]="id" class="text-sm">{{ field.label }}</label>
                        @if (field.helpText) {
                          <p class="qt-text-xs">{{ field.helpText }}</p>
                        }
                      </div>
                    </div>
                  }
                  @case ('enum') {
                    <div>
                      <label [attr.for]="id" class="qt-text-label-xs">{{ field.label }}</label>
                      <select #choice [id]="id" class="qt-select text-sm" (change)="set(field, choice.value)">
                        @for (option of field.enumValues ?? []; track option.value) {
                          <option [value]="option.value" [selected]="option.value === entry.text">{{ option.label }}</option>
                        }
                      </select>
                      @if (field.helpText) {
                        <p class="qt-text-xs mt-1">{{ field.helpText }}</p>
                      }
                    </div>
                  }
                  @case ('multi-enum') {
                    @if (entry.choices.length > 0) {
                      <qt-provider-multi-option
                        [field]="field"
                        [value]="entry.value"
                        [choices]="entry.choices"
                        (changed)="set(field, $event)"
                      />
                    }
                  }
                  @case ('number') {
                    <qt-provider-number-option [controlId]="id" [field]="field" [value]="entry.value" (changed)="set(field, $event)" />
                  }
                  @case ('string') {
                    <div>
                      <label [attr.for]="id" class="qt-text-label-xs">{{ field.label }}</label>
                      <input
                        #text
                        [id]="id"
                        type="text"
                        class="qt-input text-sm"
                        [value]="entry.text"
                        (input)="set(field, text.value)"
                      />
                      @if (field.helpText) {
                        <p class="qt-text-xs mt-1">{{ field.helpText }}</p>
                      }
                    </div>
                  }
                }
              }
            </div>
            @if (group.helpText) {
              <p class="qt-text-xs mt-3">{{ group.helpText }}</p>
            }
          </div>
        }
      </div>
    }
  `,
})
export class ProviderOptionsPanel {
  /** Sets this panel's ids apart: a dialog's panel may stand over a tab's, with the same options. */
  protected readonly panelId = mintDialogId();

  readonly schema = input<ProviderOptionsSchema | null>();
  readonly parameters = input.required<Record<string, unknown>>();
  /** The provider's fetched models, for a multi-enum that lists them. */
  readonly fetchedModels = input<string[]>(NO_MODELS);
  /** The model the profile is bound to: it gates fields, and is left out of a list of models. */
  readonly modelName = input<string>();

  /** A field was changed; the caller writes it to its record. */
  readonly parameterSet = output<ProviderOptionChange>();

  protected readonly groups = computed(() => {
    const parameters = this.parameters();
    const modelName = this.modelName();
    return (this.schema()?.groups ?? []).map((group) => ({
      title: group.title,
      helpText: group.helpText,
      fields: group.fields
        .filter((field) => shouldRenderField(field, parameters, modelName))
        .map((field) => {
          const value = fieldValue(field, parameters);
          return {
            field,
            value,
            text: typeof value === 'string' ? value : '',
            choices: field.type === 'multi-enum' ? multiEnumChoices(field, this.fetchedModels(), modelName) : [],
          };
        }),
    }));
  });

  protected set(field: ProviderOptionField, value: unknown): void {
    this.parameterSet.emit({ key: field.key, value });
  }
}
