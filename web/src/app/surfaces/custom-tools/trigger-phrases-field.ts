import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { MAX_TRIGGERS, MAX_TRIGGER_PHRASE_LENGTH, MIN_TRIGGER_PHRASE_LENGTH } from '@/lib/pascal/custom-tool.types';
import { issuesAt } from '@/lib/pascal/tool-draft';

import { WorkbenchDraft } from './workbench-draft';

/**
 * The phrases that, said by anyone in a chat, run the tool with its defaults.
 * Added with Enter or the button, taken off with the chip's ×. The port of
 * `TriggerPhrasesField`.
 */
@Component({
  selector: 'qt-trigger-phrases-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <label for="wb-trigger-phrase" class="qt-label">Trigger phrases</label>
    @if (phrases().length > 0) {
      <ul class="flex flex-wrap gap-2 mb-2" aria-label="Trigger phrases">
        @for (row of phrases(); track $index) {
          <li class="qt-badge-secondary inline-flex items-center gap-1" [class.qt-text-destructive]="row.error" [attr.title]="row.error">
            <span>{{ row.phrase }}</span>
            <button
              type="button"
              class="qt-button qt-button-ghost qt-button-sm px-1"
              [attr.aria-label]="'Remove trigger phrase ' + row.phrase"
              (click)="remove($index)"
            >×</button>
          </li>
        }
      </ul>
    }
    <div class="flex gap-2">
      <input
        #phrase
        id="wb-trigger-phrase"
        type="text"
        class="qt-input w-full"
        [value]="pending()"
        [attr.maxlength]="longest"
        [placeholder]="full() ? 'At most ' + most + ' phrases' : 'abracadabra'"
        [disabled]="full()"
        (input)="pending.set(phrase.value)"
        (keydown.enter)="$event.preventDefault(); add()"
      />
      <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="!canAdd()" (click)="add()">Add</button>
    </div>
    <p class="qt-hint">
      Said by anyone in the chat, these words run the tool with its defaults — only when the chat setting is on. Exact words, any case. {{ shortest }}–{{ longest }} characters each, up to {{ most }}.
    </p>
    @for (message of messages(); track $index) {
      <p class="text-xs qt-text-destructive mt-1">{{ message }}</p>
    }
  `,
})
export class TriggerPhrasesField {
  private readonly bench = inject(WorkbenchDraft);
  protected readonly most = MAX_TRIGGERS;
  protected readonly shortest = MIN_TRIGGER_PHRASE_LENGTH;
  protected readonly longest = MAX_TRIGGER_PHRASE_LENGTH;

  protected readonly pending = signal('');
  private readonly errors = computed(() => issuesAt(this.bench.issues(), 'error', (where) => where.section === 'triggers'));
  protected readonly phrases = computed(() =>
    this.bench.draft().triggers.map((phrase, index) => ({ phrase, error: this.errorAt(index) })),
  );
  protected readonly messages = computed(() =>
    [this.errorAt(undefined), ...this.phrases().map((row) => row.error)].filter((message) => message !== null),
  );
  protected readonly full = computed(() => this.phrases().length >= MAX_TRIGGERS);
  protected readonly canAdd = computed(() => !this.full() && this.pending().trim().length >= MIN_TRIGGER_PHRASE_LENGTH);

  protected add(): void {
    if (!this.canAdd()) return;
    const phrase = this.pending().trim();
    this.bench.change((draft) => ({ ...draft, triggers: [...draft.triggers, phrase] }));
    this.pending.set('');
  }

  protected remove(index: number): void {
    this.bench.change((draft) => ({ ...draft, triggers: draft.triggers.filter((_, i) => i !== index) }));
  }

  /** The fault of one phrase, or of the list as a whole. */
  private errorAt(index: number | undefined): string | null {
    return this.errors().find((issue) => issue.where.section === 'triggers' && issue.where.index === index)?.message ?? null;
  }
}
