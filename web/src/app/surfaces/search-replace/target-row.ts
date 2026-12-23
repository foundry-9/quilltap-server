import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { ReplaceTargetDefinition, ReplaceTargetId } from '@/lib/search-replace/targets';
import type { TargetPreview } from '@/lib/search-replace/types';
import { describeFound } from '@/lib/ui/search-replace/global-replace';

const REEMBED_BADGE = {
  immediate: { text: 'Re-embeds at once', className: 'qt-badge qt-badge-info' },
  queued: { text: 'Re-embedding queued', className: 'qt-badge qt-badge-secondary' },
  none: { text: 'No embeddings', className: 'qt-badge qt-badge-outline' },
} as const;

let nextId = 0;

/**
 * One class of record: its checkbox, what becomes of its embeddings, and what
 * the search found with a few samples. The port of `TargetRow`; the list item
 * around it is the card's.
 */
@Component({
  selector: 'qt-search-replace-target',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex items-start gap-3">
      <input
        [id]="checkId"
        type="checkbox"
        class="qt-checkbox mt-1"
        [checked]="checked()"
        [disabled]="disabled()"
        (change)="toggled.emit($any($event.target).checked)"
      />
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <label [attr.for]="checkId" class="qt-text-label">{{ target().label }}</label>
          <span [class]="badge().className">{{ badge().text }}</span>
        </div>
        <p class="qt-text-small qt-text-secondary">{{ target().description }}</p>
        <p class="qt-text-xs qt-text-secondary">{{ target().reembedNote }}</p>

        @if (found(); as preview) {
          <div class="mt-2">
            <p [class]="preview.records === 0 ? 'qt-text-small qt-text-secondary' : 'qt-text-label'">{{ describe(preview) }}</p>
            @for (note of preview.notes; track $index) {
              <p class="qt-text-xs qt-text-secondary">{{ note }}</p>
            }
            @if (preview.samples.length > 0) {
              <button
                type="button"
                class="qt-link qt-text-small mt-1"
                [attr.aria-expanded]="open()"
                [attr.aria-controls]="samplesId"
                (click)="open.set(!open())"
              >{{ open() ? 'Hide samples' : 'Show samples' }}</button>
              <ul [id]="samplesId" [hidden]="!open()" class="mt-2 flex flex-col gap-2">
                @for (sample of preview.samples; track $index) {
                  <li class="qt-text-small">
                    <span class="qt-text-secondary">{{ sample.location }}{{ sample.field ? ' (' + sample.field + ')' : '' }}</span>
                    <div>{{ sample.excerpt.before }}<mark class="qt-highlight">{{ sample.excerpt.match }}</mark>{{ sample.excerpt.after }}</div>
                    <div class="qt-text-secondary">becomes: {{ rewrite()(sample.excerpt.before) }}<mark class="qt-highlight">{{ replaceText() }}</mark>{{ rewrite()(sample.excerpt.after) }}</div>
                  </li>
                }
              </ul>
            }
          </div>
        }
      </div>
    </div>
  `,
})
export class TargetRow {
  readonly target = input.required<ReplaceTargetDefinition<ReplaceTargetId>>();
  readonly checked = input.required<boolean>();
  readonly disabled = input.required<boolean>();
  readonly replaceText = input.required<string>();
  /** Applies the replace to the text around a sample's match, so "becomes" shows every occurrence changed. */
  readonly rewrite = input.required<(text: string) => string>();
  readonly found = input<TargetPreview>();
  readonly toggled = output<boolean>();

  private readonly baseId = `sr-target-${nextId++}`;
  protected readonly checkId = `${this.baseId}-check`;
  protected readonly samplesId = `${this.baseId}-samples`;
  protected readonly open = signal(false);
  protected readonly badge = computed(() => REEMBED_BADGE[this.target().reembed]);

  protected describe(preview: TargetPreview): string {
    return describeFound(this.target().id, preview);
  }
}
