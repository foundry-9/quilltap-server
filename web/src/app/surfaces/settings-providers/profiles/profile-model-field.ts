import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { ModelSelector, type ModelInfo } from '../../../ui/model-selector';

/** The model field: a picker over a list when there is one, free text otherwise. */
export interface ShellModelField {
  /** Model ids to choose from; empty means the field is a free-text box. */
  models: string[];
  modelsWithInfo?: ModelInfo[];
  /** Free text even when a list exists (the connection editor's custom-model directive). */
  freeText?: boolean;
  /** Ids the free-text box suggests (a `datalist`). */
  suggestions?: string[];
  /** The free-text box's example. */
  placeholder: string;
  /** A list is being read: the picker waits. */
  loading?: boolean;
  showFetchedCount?: boolean;
  /** A line under the field about the chosen model (its dimensions, its description). */
  description?: string | null;
  /** A button beside the label that asks the provider for its list. */
  fetch?: { label: string; busyLabel: string; busy: boolean; disabled: boolean; title?: string; run: () => void };
  /** Why that list could not be had, shown above the picker. */
  error?: string | null;
  /** A note under the field on where the list came from; `fetched` is good news. */
  status?: { text: string; fetched: boolean } | null;
}

/**
 * The profile editor's model field: the port of `ProfileModelField`
 * (`components/profiles/ProfileEditorShell.tsx`).
 */
@Component({
  selector: 'qt-profile-model-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModelSelector],
  host: { class: 'block' },
  template: `
    @let model = field();
    <div class="flex items-center justify-between mb-2">
      <label [attr.for]="fieldId()" class="qt-text-label">Model *</label>
      @if (model.fetch; as fetch) {
        <button
          type="button"
          class="qt-button-ghost qt-button-sm"
          [disabled]="fetch.disabled"
          [attr.title]="fetch.title ?? null"
          (click)="fetch.run()"
        >
          @if (fetch.busy) {
            <span class="flex items-center gap-1"><span class="qt-spinner-sm"></span>{{ fetch.busyLabel }}</span>
          } @else {
            <ng-container>{{ fetch.label }}</ng-container>
          }
        </button>
      }
    </div>
    @if (model.error) {
      <div role="alert" class="qt-alert-error mb-2">{{ model.error }}</div>
    }
    @if (freeText()) {
      <input
        #box
        type="text"
        name="modelName"
        class="qt-input"
        [id]="fieldId()"
        [value]="value()"
        [placeholder]="model.placeholder"
        [attr.list]="model.suggestions?.length ? listId() : null"
        (input)="changed.emit(box.value)"
      />
      @if (model.suggestions?.length) {
        <datalist [id]="listId()">
          @for (suggestion of model.suggestions; track suggestion) {
            <option [value]="suggestion"></option>
          }
        </datalist>
      }
    } @else {
      <qt-model-selector
        [id]="fieldId()"
        [models]="model.models"
        [modelsWithInfo]="model.modelsWithInfo"
        [value]="value()"
        placeholder="Select or search a model"
        [disabled]="model.loading ?? false"
        [required]="true"
        [showFetchedCount]="model.showFetchedCount ?? false"
        (changed)="changed.emit($event)"
      />
    }
    @if (value() && model.description) {
      <p class="qt-text-xs mt-1">{{ model.description }}</p>
    }
    @if (model.status; as status) {
      <p [class]="status.fetched ? 'qt-text-success qt-text-small mt-1' : 'qt-text-xs mt-1'">{{ status.text }}</p>
    }
  `,
})
export class ProfileModelField {
  /** The control's id, which the label names. */
  readonly fieldId = input.required<string>();
  readonly value = input.required<string>();
  readonly field = input.required<ShellModelField>();
  readonly changed = output<string>();

  protected readonly freeText = computed(() => this.field().freeText || this.field().models.length === 0);
  protected readonly listId = computed(() => `${this.fieldId()}-suggestions`);
}
