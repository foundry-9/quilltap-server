import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';

import { LENGTH_KEYWORDS, LENGTH_UNITS, parseLength, type LengthPart } from '@/lib/themes/engine/client';

import { valueOf } from '../dom';
import { SelectValue } from '../select-value';
import { CommitText } from './commit-text';
import { NumberField } from './number-field';

const KEYWORD_PREFIX = 'kw:';
const LENGTH_KEYWORD_LIST = [...LENGTH_KEYWORDS];

/**
 * One length: a number with its unit, or one of the length keywords the type
 * check allows. A part that is a `var()` reference is shown as text. The port
 * of `LengthPartField` (`components/theme-editor/controls.tsx`).
 */
@Component({
  selector: 'qt-length-part-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommitText, NumberField, SelectValue],
  host: { class: 'contents' },
  template: `
    @let current = part();
    @if (current.kind === 'reference') {
      <qt-commit-text [value]="current.text" [label]="label() + ', as text'" [problem]="problem" (committed)="fromText($event)" />
    } @else {
      <span class="inline-flex items-center gap-1 min-w-0">
        @if (current.kind === 'number') {
          <qt-number-field [value]="current.number" [label]="label() + ', amount'" [min]="min()" (changed)="amount($event)" />
        }
        <select class="qt-select qt-text-xs" [qtSelectValue]="choice()" [attr.aria-label]="label() + ', unit'" (change)="unit(valueOf($event))">
          @for (u of units(); track u) {
            <option [value]="u">{{ u === '' ? '(no unit)' : u }}</option>
          }
          @if (keywords()) {
            @for (k of LENGTH_KEYWORD_LIST; track k) {
              <option [value]="KEYWORD_PREFIX + k">{{ k }}</option>
            }
          }
        </select>
      </span>
    }
  `,
})
export class LengthPartField {
  readonly part = input.required<LengthPart>();
  readonly label = input.required<string>();
  readonly keywords = input(true);
  readonly min = input<number>();

  readonly changed = output<LengthPart>();

  protected readonly KEYWORD_PREFIX = KEYWORD_PREFIX;
  protected readonly LENGTH_KEYWORD_LIST = LENGTH_KEYWORD_LIST;
  protected readonly valueOf = valueOf;

  /** The last amount shown, so a unit chosen after a keyword keeps it. */
  private readonly lastNumber = linkedSignal<LengthPart, number>({
    source: this.part,
    computation: (part, previous) => (part.kind === 'number' ? part.number : (previous?.value ?? 0)),
  });
  protected readonly units = computed<readonly string[]>(() => {
    const part = this.part();
    return part.kind === 'number' && part.unit === '' ? ['', ...LENGTH_UNITS] : [...LENGTH_UNITS];
  });
  protected readonly choice = computed(() => {
    const part = this.part();
    // Read with every part, so each amount shown is remembered before a keyword replaces it.
    this.lastNumber();
    if (part.kind === 'keyword') return `${KEYWORD_PREFIX}${part.word}`;
    return part.kind === 'number' ? part.unit : '';
  });

  protected readonly problem = (text: string): string | null =>
    parseLength(text, { keywords: this.keywords() }) ? null : `“${text}” is not a length. It will not be applied.`;

  protected fromText(text: string): void {
    const part = parseLength(text, { keywords: this.keywords() });
    if (part) this.changed.emit(part);
  }

  protected amount(number: number): void {
    const part = this.part();
    if (part.kind !== 'number') return;
    this.changed.emit({ kind: 'number', number, unit: part.unit === '' && number !== 0 ? 'px' : part.unit });
  }

  protected unit(choice: string): void {
    if (choice.startsWith(KEYWORD_PREFIX)) this.changed.emit({ kind: 'keyword', word: choice.slice(KEYWORD_PREFIX.length) });
    else this.changed.emit({ kind: 'number', number: choice === '' ? 0 : this.lastNumber(), unit: choice });
  }
}
