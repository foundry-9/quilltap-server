import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import type { ModelInfo, ModelWarning } from '@/lib/ui/model-info';

import { clickOutside } from './click-outside';
import { Icon } from './icon';

export type { ModelInfo, ModelWarning };

let nextListId = 0;

/**
 * The model picker of a profile form: the port of `ModelSelector`
 * (`components/settings/model-selector.tsx`).
 *
 * Ten models or fewer are a plain `<select>`. More than ten are a search box
 * (a combobox) over a list of option buttons: typing narrows the list, Down
 * moves into it, Up and Down walk it, and Up from the first option returns to
 * the search box. The value is the caller's: the selector reports a choice
 * with `changed` and shows whatever `value` it is then given.
 *
 * Under either form it lists the chosen model's warnings, when
 * `modelsWithInfo` carries any.
 *
 * @example
 * <label for="model">Model</label>
 * <qt-model-selector id="model" [models]="models()" [value]="model()" (changed)="model.set($event)" />
 */
@Component({
  selector: 'qt-model-selector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet],
  // `id` is an input here and belongs on the field inside, so a caller's
  // plain attribute must not also stay on the host as a second element with
  // that id.
  host: { class: 'contents', '[attr.id]': 'null' },
  template: `
    <ng-template #warningList>
      @if (warnings().length > 0) {
        <div class="mt-2 space-y-1">
          @for (warning of warnings(); track $index) {
            <div [class]="warningClass(warning.level)">
              <span class="mr-2">{{ warningIcon(warning.level) }}</span>{{ warning.message }}
            </div>
          }
        </div>
      }
    </ng-template>

    @if (!searchMode()) {
      <!-- Simple dropdown for ten models or fewer -->
      <div>
        <select
          class="qt-select"
          [attr.id]="id() ?? null"
          [attr.aria-label]="ariaLabel()"
          [disabled]="disabled()"
          [required]="required()"
          (change)="pick($event)"
        >
          <option value="" [selected]="!value()">{{ placeholder() }}</option>
          @for (model of sortedModels(); track model) {
            <option [value]="model" [selected]="model === value()">{{ model }}{{ suffix(model) }}</option>
          }
        </select>
        <ng-container [ngTemplateOutlet]="warningList" />
      </div>
    } @else {
      <!-- Search box and dropdown for more than ten -->
      <div #container class="relative">
        <div class="relative">
          <input
            #search
            type="text"
            role="combobox"
            class="qt-input pr-8"
            aria-autocomplete="list"
            [attr.id]="id() ?? null"
            [attr.aria-label]="ariaLabel()"
            [attr.aria-expanded]="open()"
            [attr.aria-controls]="listId"
            [value]="open() ? searchInput() : value()"
            [placeholder]="placeholder()"
            [disabled]="disabled()"
            [required]="required() && !value()"
            (input)="searchInput.set(search.value)"
            (focus)="open.set(true)"
            (keydown)="onSearchKeydown($event)"
          />
          <button
            type="button"
            class="absolute right-2 top-1/2 -translate-y-1/2 p-1 qt-hover-accent rounded disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="Toggle model list"
            [attr.aria-expanded]="open()"
            [disabled]="disabled()"
            (click)="open.set(!open())"
          >
            <qt-icon name="arrow-down" class="w-4 h-4 transition-transform" [class.rotate-180]="open()" />
          </button>
        </div>

        @if (open()) {
          <div
            class="absolute top-full left-0 right-0 mt-1 qt-bg-card border qt-border-default rounded-lg qt-shadow-lg z-10 max-h-64 overflow-y-auto"
          >
            @if (filteredModels().length > 0) {
              <ul #list class="py-1" role="listbox" [id]="listId" [attr.aria-label]="ariaLabel() ?? placeholder()">
                @for (model of filteredModels(); track model) {
                  <li role="none">
                    <button
                      type="button"
                      role="option"
                      class="w-full text-left px-3 py-2 qt-hover-accent transition-colors"
                      [class]="value() === model ? 'qt-bg-primary qt-text-on-primary' : 'qt-text'"
                      [attr.aria-selected]="value() === model"
                      (keydown)="onOptionKeydown($event)"
                      (click)="select(model)"
                    >
                      <span class="flex items-center justify-between">
                        <span>{{ model }}</span>
                        @if (infoFor(model); as info) {
                          <span class="ml-2 inline-flex gap-1">
                            @if (info.experimental) {
                              <span class="text-xs px-1.5 py-0.5 rounded qt-bg-primary/10 qt-text-brand">experimental</span>
                            }
                            @if (info.deprecated) {
                              <span class="text-xs px-1.5 py-0.5 rounded qt-bg-destructive/10 qt-text-destructive">deprecated</span>
                            }
                            @if (hasWarning(info)) {
                              <span class="text-xs">⚠️</span>
                            }
                          </span>
                        }
                      </span>
                    </button>
                  </li>
                }
              </ul>
            } @else {
              <div class="px-3 py-2 qt-text-small">No models match &quot;{{ searchInput() }}&quot;</div>
            }
          </div>
        }

        @if (showFetchedCount() && models().length > 0) {
          <p class="qt-text-xs mt-1">Showing {{ models().length }} fetched models from provider</p>
        }

        <ng-container [ngTemplateOutlet]="warningList" />
      </div>
    }
  `,
})
export class ModelSelector {
  /** The model ids to choose from; shown sorted by name. */
  readonly models = input.required<string[]>();
  /** What is known about the models: badges in the list, warnings for the chosen one. */
  readonly modelsWithInfo = input<ModelInfo[]>();
  /** The chosen model id, or `''` for none. */
  readonly value = input.required<string>();
  readonly placeholder = input('Select or search a model');
  readonly disabled = input(false);
  readonly required = input(false);
  /** Under the search box, say how many models the provider sent. */
  readonly showFetchedCount = input(false);
  /** id for the select or search input, so a caller's `<label for>` names it. */
  readonly id = input<string>();
  /** Accessible name when no `<label for>` names the field (default: the placeholder). */
  readonly label = input<string>();

  /** A model was chosen (`''` when the plain select is set back to its placeholder). */
  readonly changed = output<string>();

  protected readonly searchInput = signal('');
  protected readonly open = signal(false);
  protected readonly listId = `qt-model-list-${++nextListId}`;

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');

  // Without a caller's <label for>, an explicit label or else the placeholder
  // is the field's accessible name.
  protected readonly ariaLabel = computed(() => (this.id() ? null : (this.label() ?? this.placeholder())));

  protected readonly sortedModels = computed(() => [...this.models()].sort((a, b) => a.localeCompare(b)));
  protected readonly searchMode = computed(() => this.models().length > 10);

  protected readonly filteredModels = computed(() => {
    const query = this.searchInput().toLowerCase();
    return query ? this.sortedModels().filter((model) => model.toLowerCase().includes(query)) : this.sortedModels();
  });

  /** The chosen model's warnings. */
  protected readonly warnings = computed<ModelWarning[]>(() => {
    const value = this.value();
    return (value ? this.infoFor(value)?.warnings : undefined) ?? [];
  });

  constructor() {
    // A press outside closes the list.
    clickOutside({
      element: () => this.container()?.nativeElement,
      onClickOutside: () => this.open.set(false),
      enabled: () => this.open(),
    });

    // The search box takes focus when the list opens (the toggle button opens
    // it too, and typing must then land in the box).
    afterRenderEffect(() => {
      if (this.open() && this.searchMode()) this.search()?.nativeElement.focus();
    });
  }

  protected infoFor(modelId: string): ModelInfo | undefined {
    return this.modelsWithInfo()?.find((model) => model.id === modelId);
  }

  protected suffix(modelId: string): string {
    const info = this.infoFor(modelId);
    if (info?.experimental) return ' (experimental)';
    if (info?.deprecated) return ' (deprecated)';
    return '';
  }

  protected hasWarning(info: ModelInfo): boolean {
    return !!info.warnings?.some((warning) => warning.level === 'warning');
  }

  protected warningIcon(level: ModelWarning['level']): string {
    switch (level) {
      case 'error':
        return '🚫';
      case 'warning':
        return '⚠️';
      case 'info':
      default:
        return 'ℹ️';
    }
  }

  protected warningClass(level: ModelWarning['level']): string {
    switch (level) {
      case 'error':
        return 'qt-alert-error';
      case 'warning':
        return 'qt-alert-warning';
      case 'info':
      default:
        return 'qt-alert-info';
    }
  }

  /** The plain select changed. */
  protected pick(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const picked = select.value;
    // The value is the caller's: show theirs until they hand the new one
    // back, so a caller that refuses a choice is not contradicted on screen.
    select.value = this.value();
    this.changed.emit(picked);
  }

  protected select(model: string): void {
    this.changed.emit(model);
    this.open.set(false);
    this.searchInput.set('');
  }

  protected onSearchKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      // An open list takes the Escape for itself; a dialog around the
      // selector must not read it as "close me" and discard the form (#257).
      // A closed list leaves Escape alone, so it still closes the dialog.
      if (!this.open()) return;
      event.preventDefault();
      event.stopPropagation();
      this.open.set(false);
      this.searchInput.set('');
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.open.set(true);
      // Move into the list; the options are buttons, so Tab and Enter work there.
      requestAnimationFrame(() => this.options()[0]?.focus());
    }
  }

  /** Up and Down between options; Up from the first returns to the search box. */
  protected onOptionKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      // Close the list and hand focus back, without letting a dialog around
      // the selector take the Escape as "close me".
      event.preventDefault();
      event.stopPropagation();
      this.open.set(false);
      this.searchInput.set('');
      this.search()?.nativeElement.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const options = this.options();
    const index = options.indexOf(event.currentTarget as HTMLElement);
    const next = event.key === 'ArrowDown' ? options[index + 1] : options[index - 1];
    if (next) next.focus();
    else if (event.key === 'ArrowUp') this.search()?.nativeElement.focus();
  }

  private options(): HTMLElement[] {
    return Array.from(this.list()?.nativeElement.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
  }
}
