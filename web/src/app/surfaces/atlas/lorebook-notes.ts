import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { SKIP_WORDS, lossLines, plural } from '@/lib/atlas/lorebook-words';
import type { LorebookImportLosses, LorebookSkip } from '@/lib/sillytavern/lorebook';

/**
 * What a lorebook import says beside its count, before and after filing: the
 * entries that stay always on, what of SillyTavern does not come along, and
 * what is left out. The port of `AlwaysOnNote`, `LossList` and `SkipList`
 * (`components/atlas/AtlasLorebookImportDialog.tsx`).
 */
@Component({
  selector: 'qt-lorebook-notes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (alwaysOn(); as count) {
      <p class="mt-3 text-sm qt-text-secondary">
        {{ plural(count, 'entry was', 'entries were') }} always-on (&ldquo;constant&rdquo;) in SillyTavern, and {{ count === 1 ? 'stays' : 'stay' }} always on
        here: told to every character who can reach {{ count === 1 ? 'it' : 'them' }}, on every turn, named or not.
      </p>
    }
    @if (lines().length > 0) {
      <div class="mt-3">
        <p class="text-sm qt-text-secondary">What does not come along from SillyTavern:</p>
        <ul class="mt-1 text-sm qt-text-secondary list-disc pl-5">
          @for (line of lines(); track line) {
            <li>{{ line }}</li>
          }
        </ul>
      </div>
    }
    @if (skipped().length > 0) {
      <div class="mt-3">
        <p class="text-sm qt-text-secondary">Left out ({{ skipped().length }}):</p>
        <ul class="mt-1 max-h-40 overflow-y-auto text-sm qt-text-secondary list-disc pl-5">
          @for (skip of skipped(); track $index) {
            <li>{{ skip.label }} — {{ skipWords[skip.reason] }}</li>
          }
        </ul>
      </div>
    }
  `,
})
export class LorebookNotes {
  /** How many entries are (or were) filed always on. */
  readonly alwaysOn = input.required<number>();
  readonly losses = input.required<LorebookImportLosses>();
  readonly skipped = input.required<readonly LorebookSkip[]>();

  protected readonly plural = plural;
  protected readonly skipWords = SKIP_WORDS;
  protected readonly lines = computed(() => lossLines(this.losses()));
}
