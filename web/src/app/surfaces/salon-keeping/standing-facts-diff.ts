import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { standingFactsDiff, standingFactsWords } from '@/lib/ui/history/standing-diff';

const MARKS = { ins: '+ ', del: '− ', equal: '  ' } as const;
const COLOURS = { ins: 'qt-text-success', del: 'qt-text-destructive line-through', equal: 'qt-text-secondary' } as const;

/**
 * A proposed change to a history's standing facts: the lines that change, and
 * the proposed text, which may be edited. The port of `StandingFactsDiff`
 * (`components/history/StandingFactsDiff.tsx`).
 */
@Component({
  selector: 'qt-standing-facts-diff',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-2' },
  template: `
    <div class="qt-text-small qt-text-secondary">Changes against the standing facts as they are now:</div>
    <!-- Kept on one line: the white space inside a pre is drawn. -->
    <pre class="qt-code-block text-xs max-h-60 overflow-auto whitespace-pre-wrap" aria-label="Proposed changes">@for (line of lines(); track $index) {<div [class]="line.colour">{{ line.text }}</div>} @empty {No change.}</pre>
    <textarea
      #text
      class="qt-textarea w-full font-mono text-xs"
      rows="8"
      [attr.aria-label]="label()"
      [value]="proposed()"
      (input)="edited.emit(text.value)"
    ></textarea>
    @if (overCap(); as over) {
      <p class="qt-text-small qt-text-warning">{{ over.words }} words: over the {{ over.cap }}-word cap. Every character in scope carries this file in every prompt.</p>
    }
  `,
})
export class StandingFactsDiff {
  /** The file as it stands now. */
  readonly current = input.required<string>();
  readonly proposed = input.required<string>();
  /** Accessible name for the text area. */
  readonly label = input.required<string>();
  /** The most words the file should hold; past it, it says so. */
  readonly capWords = input<number>();

  readonly edited = output<string>();

  protected readonly lines = computed(() => {
    const ops = standingFactsDiff(this.current(), this.proposed());
    if (ops.every((op) => op.type === 'equal')) return [];
    return ops.map((op) => ({ text: MARKS[op.type] + (op.line || ' '), colour: COLOURS[op.type] }));
  });
  protected readonly overCap = computed(() => {
    const cap = this.capWords();
    const words = standingFactsWords(this.proposed());
    return cap !== undefined && words > cap ? { words, cap } : null;
  });
}
