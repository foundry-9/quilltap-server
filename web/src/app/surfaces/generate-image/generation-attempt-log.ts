import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';

import { IMAGE_GENERATION_STAGE_LABELS, lostPicturesNotice } from '@/lib/image-gen/generation-record';
import { formatDuration, optionText, type GenerationAttempt } from '@/lib/ui/image-generation/attempts';
import type { GeneratedImageFile } from '@/lib/ui/image-generation/requests';

import { Icon } from '../../ui/icon';
import { Spinner } from '../../ui/spinner';

/**
 * One press of Generate in the log: which profile, provider and model were
 * asked, with which changed options and prompt; while it runs, the stage it has
 * reached and for how long; once done, the pictures and the prompt actually
 * sent, or how it failed.
 */
@Component({
  // eslint-disable-next-line @angular-eslint/component-selector -- a list holds only list items, so the entry is the <li> itself, and the list's spacing falls on it
  selector: 'li[qtGenerationAttempt]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Spinner],
  host: {
    class: 'qt-card p-3 space-y-2',
    'data-testid': 'generation-attempt',
    '[attr.aria-busy]': 'running()',
    '[attr.data-status]': 'attempt().status',
  },
  template: `
    @let entry = attempt();
    <div class="flex items-start justify-between gap-3">
      <div class="flex items-center gap-2 min-w-0">
        @if (running()) {
          <qt-spinner svgClass="h-4 w-4 flex-shrink-0" />
        } @else if (entry.status === 'succeeded') {
          <qt-icon name="check-circle" class="w-4 h-4 flex-shrink-0 qt-text-success" />
        } @else {
          <qt-icon name="alert-circle" class="w-4 h-4 flex-shrink-0 qt-text-destructive" />
        }
        <div class="min-w-0">
          <div class="qt-text-small font-medium truncate">{{ entry.profileName }}</div>
          <div class="qt-text-xs qt-text-secondary truncate">{{ askedOf() }}</div>
        </div>
      </div>
      <div class="qt-text-xs qt-text-secondary text-right flex-shrink-0">
        <div>{{ startedAt() }}</div>
        @if (running()) {
          <div>{{ since(entry.startedAt) }}</div>
        } @else if (entry.durationMs !== undefined) {
          <div>{{ duration(entry.durationMs) }}</div>
        }
      </div>
    </div>

    @if (options().length > 0) {
      <div class="flex flex-wrap gap-1" aria-label="Options changed for this picture">
        @for (option of options(); track option.key) {
          <span class="qt-badge qt-text-xs">{{ option.key }}: {{ option.text }}</span>
        }
      </div>
    }

    <p class="qt-text-small whitespace-pre-wrap break-words">{{ entry.prompt }}</p>

    @if (running()) {
      <div class="qt-text-small qt-text-secondary" role="status">{{ stage() }} — {{ since(entry.stageStartedAt) }}</div>
    }

    @if (entry.answeredBy; as answered) {
      <p class="qt-text-xs qt-text-secondary">The Concierge rerouted this one: painted by {{ answered.profileName }}{{ answered.model ? ' (' + answered.model + ')' : '' }}.</p>
    }

    @if (entry.sentPrompt && entry.sentPrompt !== entry.prompt.trim()) {
      <details>
        <summary class="cursor-pointer qt-text-xs qt-text-secondary">
          {{ entry.useScene ? 'The prompt crafted from the scene' : 'The prompt as sent' }}
        </summary>
        <p class="mt-1 qt-text-xs whitespace-pre-wrap break-words">{{ entry.sentPrompt }}</p>
      </details>
    }

    @if (entry.status === 'failed') {
      <div class="qt-text-small space-y-1" role="alert">
        <div class="font-medium qt-text-destructive">{{ failureSentence() }}</div>
        @if (entry.failure; as failure) {
          @if (failure.detail) {
            <div class="qt-text-xs qt-text-secondary break-words">The provider said: {{ failure.detail }}</div>
          } @else if (entry.error) {
            <div class="qt-text-xs qt-text-secondary break-words">{{ entry.error }}</div>
          }
          @if (failure.kind === 'refused') {
            <div class="qt-text-xs qt-text-secondary">The Concierge keeps his own record of the refusal.</div>
          }
          @if (failure.profilesTried > 1) {
            <div class="qt-text-xs qt-text-secondary">{{ failure.profilesTried }} image profiles were tried.</div>
          }
        }
      </div>
    }

    @if (entry.failed) {
      <p class="qt-text-small qt-text-warning" role="status">{{ lostNotice(entry.failed) }}</p>
    }

    @if (entry.images?.length) {
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
        @for (image of entry.images; track image.id) {
          @let isChosen = selected().has(image.id);
          <div class="relative group">
            <button type="button" class="block w-full" aria-label="View picture" (click)="viewed.emit(image)">
              <img
                [src]="image.filepath"
                [alt]="image.revisedPrompt || image.generationRevisedPrompt || entry.prompt"
                class="w-full aspect-square object-cover rounded border"
                [class]="isChosen ? 'qt-border-primary border-2' : 'qt-border-default'"
              />
            </button>
            @if (selectable()) {
              <label class="absolute top-1 left-1 flex items-center gap-1 rounded px-1.5 py-0.5 qt-bg-overlay-medium qt-text-overlay qt-text-xs cursor-pointer">
                <input
                  type="checkbox"
                  class="qt-checkbox"
                  aria-label="Keep this picture"
                  [checked]="isChosen"
                  (change)="selectionToggled.emit(image.id)"
                />
                Keep
              </label>
            }
            <button
              type="button"
              class="absolute top-1 right-1 p-1.5 qt-bg-overlay-btn rounded-full opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              title="Download"
              aria-label="Download picture"
              (click)="downloaded.emit(image)"
            >
              <qt-icon name="download" class="w-4 h-4 qt-text-overlay" />
            </button>
          </div>
        }
      </div>
    }
  `,
})
export class GenerationAttemptEntry {
  readonly attempt = input.required<GenerationAttempt>();
  readonly selectable = input.required<boolean>();
  readonly selected = input.required<ReadonlySet<string>>();
  readonly selectionToggled = output<string>();
  readonly viewed = output<GeneratedImageFile>();
  readonly downloaded = output<GeneratedImageFile>();

  protected readonly running = computed(() => this.attempt().status === 'running');
  protected readonly duration = formatDuration;
  protected readonly lostNotice = lostPicturesNotice;
  private readonly now = signal(Date.now());

  protected readonly askedOf = computed(() => {
    const { provider, model, useScene, count } = this.attempt();
    return `${provider} · ${model}${useScene ? ' · from the scene' : ''}${count > 1 ? ` · ${count} pictures` : ''}`;
  });
  protected readonly startedAt = computed(() => new Date(this.attempt().startedAt).toLocaleTimeString());
  protected readonly options = computed(() =>
    Object.entries(this.attempt().options).map(([key, value]) => ({ key, text: optionText(value) })),
  );
  protected readonly stage = computed(() => this.attempt().stageLabel || IMAGE_GENERATION_STAGE_LABELS[this.attempt().stage]);
  protected readonly failureSentence = computed(() => {
    const { failure, error } = this.attempt();
    return failure ? `Failed while ${IMAGE_GENERATION_STAGE_LABELS[failure.stage].toLowerCase()}: ${failure.summary}` : error;
  });

  constructor() {
    // Ticks once a second while the attempt runs, for its clocks.
    effect((onCleanup) => {
      if (!this.running()) return;
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
  }

  protected since(moment: number): string {
    return formatDuration(this.now() - moment);
  }
}

/**
 * The attempt log (#595) and the session's gallery (#593) in one list: one
 * entry per press of Generate, newest first.
 */
@Component({
  selector: 'qt-generation-attempt-log',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GenerationAttemptEntry, Icon],
  host: { class: 'block' },
  template: `
    @if (attempts().length === 0) {
      <div class="qt-card p-6 text-center qt-text-secondary">
        <qt-icon name="image" class="w-12 h-12 mx-auto mb-3 opacity-50" />
        <p class="qt-text-small">{{ emptyMessage() }}</p>
      </div>
    } @else {
      <ol class="space-y-3" aria-label="Attempts">
        @for (attempt of attempts(); track attempt.id) {
          <li
            qtGenerationAttempt
            [attempt]="attempt"
            [selectable]="selectable()"
            [selected]="selected()"
            (selectionToggled)="selectionToggled.emit($event)"
            (viewed)="viewed.emit($event)"
            (downloaded)="downloaded.emit($event)"
          ></li>
        }
      </ol>
    }
  `,
})
export class GenerationAttemptLog {
  readonly attempts = input.required<readonly GenerationAttempt[]>();
  /** Offer a tick box on each picture (the Salon's dialog). */
  readonly selectable = input.required<boolean>();
  readonly selected = input.required<ReadonlySet<string>>();
  /** Said when the log is empty. */
  readonly emptyMessage = input.required<string>();

  /** A picture's tick was turned: its id. */
  readonly selectionToggled = output<string>();
  readonly viewed = output<GeneratedImageFile>();
  readonly downloaded = output<GeneratedImageFile>();
}
