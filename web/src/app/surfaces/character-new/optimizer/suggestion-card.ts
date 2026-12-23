import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { suggestionTextLimit } from '@/lib/characters/optimizer-limits';
import type { OptimizerSuggestion, SuggestionDecision } from '@/lib/ui/character/optimizer';
import { FIELD_HINT_KEYS, PROMPT_FIELD_HINTS, type PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints';
import { charCountClass } from '@/lib/utils/char-count';

import { Autofocus } from '../../../ui/autofocus';
import { Icon } from '../../../ui/icon';
import { asText, suggestionBadge, suggestionLabel } from './suggestion-text';

const SIGNIFICANCE = {
  high: { label: 'High Significance', bar: 'w-full qt-bg-destructive' },
  medium: { label: 'Moderate Significance', bar: 'w-2/3 qt-bg-warning' },
  low: { label: 'Minor Significance', bar: 'w-1/3 qt-bg-muted-foreground' },
} as const;

let nextCardId = 0;

/**
 * One proposed refinement, to accept, reject or amend. The port of
 * `SuggestionCard`
 * (`components/characters/optimizer/components/SuggestionCard.tsx`).
 *
 * The wording being amended (`draft`) is the owner's, kept by suggestion, so
 * turning to another proposal neither loses it nor carries it across; React's
 * card carries it across. And "Accepted (Edited)" stays accepted as edited:
 * React's puts the model's wording back without a word.
 */
@Component({
  selector: 'qt-optimizer-suggestion-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Icon],
  host: { class: 'flex flex-col', '[class.flex-1]': 'editing()' },
  template: `
    <div class="qt-card flex flex-col gap-4" [class]="frame()">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <span class="text-xs" [class]="badge()">{{ label() }}</span>
        <span class="qt-caption">Proposal {{ index() + 1 }} of {{ total() }}</span>
      </div>

      <div class="flex items-center gap-2">
        <div class="flex-1 h-1.5 qt-bg-muted rounded-full overflow-hidden">
          <div class="h-full rounded-full transition-all" [class]="significance().bar"></div>
        </div>
        <span class="qt-caption">{{ significance().label }}</span>
      </div>

      @if (editing()) {
        <div class="flex flex-col gap-2 flex-1 min-h-0">
          <span [id]="id + '-amend-label'" class="qt-caption uppercase tracking-wider">Amend the Proposed Wording</span>
          <textarea
            #wording
            qtAutofocus
            class="qt-textarea text-sm min-h-[200px] flex-1 resize-y"
            [attr.aria-labelledby]="id + '-amend-label'"
            [attr.aria-describedby]="limit() !== null ? id + '-amend-count' : null"
            [attr.aria-invalid]="tooLong() || null"
            [value]="draft() ?? ''"
            (input)="drafted.emit(wording.value)"
          ></textarea>
          @if (limit(); as most) {
            <span [id]="id + '-amend-count'" class="qt-text-xs text-right" [class]="countClass()">{{ (draft() ?? '').length }}/{{ most }}</span>
          }
          <div class="flex gap-2 justify-end">
            <button type="button" class="qt-button-ghost qt-button-sm" (click)="drafted.emit(null)">Abandon Edits</button>
            <button type="button" class="qt-button-primary qt-button-sm" [disabled]="tooLong()" (click)="amended.emit(draft() ?? '')">
              Accept Amended Version
            </button>
          </div>
        </div>
      } @else {
        @if (example(); as shape) {
          <p class="text-xs qt-text-secondary">Written as: <em>{{ shape }}</em></p>
        }

        <div class="flex flex-col gap-3">
          <div class="flex flex-col gap-1">
            <span class="qt-caption uppercase tracking-wider">Present Wording</span>
            @if (present(); as text) {
              <p class="qt-body-sm qt-bg-muted/50 rounded-md p-3 leading-relaxed border qt-border-default/50">{{ text }}</p>
            } @else {
              <p class="qt-body-sm italic qt-text-secondary qt-bg-muted/30 rounded-md p-3 border border-dashed qt-border-default">
                (This field is presently unoccupied — the suggestion would furnish it anew)
              </p>
            }
          </div>

          <div class="flex flex-col gap-1">
            <span class="qt-caption uppercase tracking-wider qt-text-brand/70">{{ edited() ? 'Your Amended Wording' : 'Proposed Refinement' }}</span>
            <p
              class="qt-body-sm rounded-md p-3 leading-relaxed border"
              [class]="edited() ? 'qt-bg-primary/5 qt-border-primary/30' : 'qt-bg-success/5 qt-border-success/20'"
            >{{ (edited() && edit()) || proposed() }}</p>
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <span class="qt-caption uppercase tracking-wider">Rationale</span>
          <p class="qt-body-sm qt-text-secondary leading-relaxed">{{ rationale() }}</p>
        </div>

        @if (excerpts().length > 0) {
          <div class="border-t qt-border-default pt-3">
            <button
              type="button"
              class="flex items-center gap-1.5 qt-caption hover:qt-text transition-colors w-full text-left"
              (click)="evidenceShown.set(!evidenceShown())"
            >
              <qt-icon name="chevron-right" class="w-3.5 h-3.5 transition-transform" [class.rotate-90]="evidenceShown()" />
              <span>{{ evidenceShown() ? 'Conceal' : 'Consult' }} the evidence ({{ excerpts().length }} {{ excerpts().length === 1 ? 'excerpt' : 'excerpts' }})</span>
            </button>
            @if (evidenceShown()) {
              <div class="mt-2 flex flex-col gap-2">
                @for (excerpt of excerpts(); track $index) {
                  <blockquote class="border-l-2 qt-border-primary/40 pl-3 py-1 qt-body-sm italic qt-text-secondary leading-relaxed">&ldquo;{{ excerpt }}&rdquo;</blockquote>
                }
              </div>
            }
          </div>
        }

        <div class="flex gap-2 flex-wrap pt-1 border-t qt-border-default">
          @if (decision() === 'accepted' || edited()) {
            <button type="button" class="qt-button-ghost qt-button-sm flex-1 min-w-[80px] qt-text-success">
              <qt-icon name="check" class="w-3.5 h-3.5" />
              {{ edited() ? 'Accepted (Edited)' : 'Accepted' }}
            </button>
          } @else {
            <button type="button" class="qt-button-success qt-button-sm flex-1 min-w-[80px]" (click)="decided.emit('accepted')">
              <qt-icon name="check" class="w-3.5 h-3.5" />
              Accept
            </button>
          }
          @if (decision() === 'rejected') {
            <button type="button" class="qt-button-ghost qt-button-sm flex-1 min-w-[80px] qt-text-destructive" (click)="decided.emit('accepted')">
              <qt-icon name="close" class="w-3.5 h-3.5" />
              Rejected
            </button>
          } @else {
            <button type="button" class="qt-button-secondary qt-button-sm flex-1 min-w-[80px]" (click)="decided.emit('rejected')">
              <qt-icon name="close" class="w-3.5 h-3.5" />
              Reject
            </button>
          }
          <button type="button" class="qt-button-secondary qt-button-sm flex-1 min-w-[80px]" (click)="drafted.emit(edit() ?? proposed())">
            <qt-icon name="pencil" class="w-3.5 h-3.5" />
            Edit &amp; Accept
          </button>
        </div>
      }
    </div>
  `,
})
export class OptimizerSuggestionCard {
  readonly suggestion = input.required<OptimizerSuggestion>();
  readonly decision = input<SuggestionDecision>();
  /** The operator's own wording, once accepted. */
  readonly edit = input<string>();
  /** The wording being amended; absent while none is. */
  readonly draft = input<string>();
  readonly index = input.required<number>();
  readonly total = input.required<number>();

  readonly decided = output<SuggestionDecision>();
  /** The wording being amended has changed; null gives it up. */
  readonly drafted = output<string | null>();
  /** The amended wording is accepted. */
  readonly amended = output<string>();

  protected readonly id = `qt-optimizer-card-${++nextCardId}`;
  protected readonly evidenceShown = signal(false);

  protected readonly editing = computed(() => this.draft() !== undefined);
  protected readonly edited = computed(() => this.decision() === 'edited');
  protected readonly label = computed(() => suggestionLabel(this.suggestion()));
  protected readonly badge = computed(() => suggestionBadge(this.suggestion()));
  protected readonly proposed = computed(() => asText(this.suggestion().proposedValue));
  protected readonly present = computed(() => asText(this.suggestion().currentValue));
  protected readonly rationale = computed(() => asText(this.suggestion().rationale));
  protected readonly excerpts = computed(() => (this.suggestion().memoryExcerpts ?? []).map(asText));
  protected readonly example = computed(() => {
    const key = FIELD_HINT_KEYS[this.suggestion().field];
    const hint: PromptFieldHint | undefined = key && PROMPT_FIELD_HINTS[key];
    return hint?.example;
  });
  protected readonly significance = computed(() => {
    const weight = this.suggestion().significance;
    return SIGNIFICANCE[weight >= 0.6 ? 'high' : weight >= 0.3 ? 'medium' : 'low'];
  });
  protected readonly frame = computed(() => {
    const look = this.decision() === 'rejected' ? 'qt-border-destructive/30 opacity-75' : this.decision() ? 'qt-border-success/40' : '';
    return this.editing() ? `flex-1 ${look}` : look;
  });

  /** An image prompt over its cap makes the server refuse the whole save, so one that runs over cannot be accepted. */
  protected readonly limit = computed(() => suggestionTextLimit(this.suggestion()));
  protected readonly tooLong = computed(() => {
    const limit = this.limit();
    return limit !== null && (this.draft() ?? '').length > limit;
  });
  protected readonly countClass = computed(() => charCountClass((this.draft() ?? '').length, this.limit() ?? 0));
}
