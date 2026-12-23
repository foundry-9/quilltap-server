import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import {
  progressionPlaceholders,
  renderProgressionCardLine,
  renderProgressionSummaryLine,
} from '@/lib/progressions/engine';
import type { ActiveProgression } from '@/lib/ui/home/character-card';

import { Icon } from '../../ui/icon';
import { Tooltip, TooltipContent } from '../../ui/tooltip';

/**
 * One progression under way on a portrait card: name, slim meter, progress
 * line; the summary in its tooltip. An open-ended one has nothing to fill, so
 * no meter: just the time since it began. The port of `ProgressionRow`
 * (`components/homepage/CharacterCard.tsx`).
 *
 * It is the list item itself, because a list holds only list items.
 */
@Component({
  // eslint-disable-next-line @angular-eslint/component-selector -- a list holds only list items, so the row is the <li> itself
  selector: 'li[qtHomeProgression]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip, TooltipContent],
  host: {
    class: 'qt-character-card-progression',
    '[attr.data-private]': 'progression().public ? null : "true"',
  },
  template: `
    <qt-tooltip>
      <span class="qt-character-card-progression-body">
        <span class="qt-character-card-progression-name">
          @if (!progression().public) {
            <qt-icon name="lock" class="qt-character-card-progression-lock w-3 h-3 shrink-0" />
          }
          <span>
            @if (!progression().public) {
              <span class="sr-only">Private:&ngsp;</span>
            }
            {{ progression().name }}
          </span>
        </span>
        @if (!derived().openEnded) {
          <span
            class="qt-progress qt-progress-sm"
            role="progressbar"
            aria-valuemin="0"
            aria-valuemax="100"
            [attr.aria-valuenow]="percent()"
            [attr.aria-label]="progression().name"
          >
            <span class="qt-progress-fill" [style.width.%]="percent()"></span>
          </span>
        }
        <span class="qt-text-xs qt-text-secondary">{{ line() }}</span>
      </span>
      <ng-template qtTooltipContent>
        <span class="qt-tooltip-body">
          @if (!progression().public) {
            <span class="block">Private: only {{ characterName() }} is told of this.</span>
          }
          <span class="block">{{ summary() }}</span>
          <span class="qt-tooltip-hint block">
            @if (derived().openEnded) {Since {{ values().start }}} @else {{{ values().start }} &rarr; {{ values().end }}}
          </span>
        </span>
      </ng-template>
    </qt-tooltip>
  `,
})
export class ProgressionRow {
  readonly entry = input.required<ActiveProgression>();
  readonly characterName = input.required<string>();

  protected readonly progression = computed(() => this.entry().progression);
  protected readonly derived = computed(() => this.entry().derived);
  protected readonly values = computed(() => progressionPlaceholders(this.progression(), this.derived()));
  protected readonly percent = computed(() => Math.round(this.derived().percentClamped));
  protected readonly line = computed(() => renderProgressionCardLine(this.progression(), this.derived()));
  protected readonly summary = computed(() => renderProgressionSummaryLine(this.progression(), this.derived()));
}
