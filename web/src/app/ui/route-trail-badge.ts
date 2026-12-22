import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import {
  ROUTE_OUTCOME_GLYPH,
  collapseRouteTrail,
  describeRouteAttempt,
  routeOutcomeLabel,
} from '@/lib/chat/route-trail-display';
import type { RouteAttempt } from '@/lib/schemas/chat.types';

import { ProviderModelBadge } from './provider-model-badge';

/**
 * The call sheet under an assistant avatar: every connection profile tried for
 * the turn, first asked at the top, the one that answered at the bottom. The
 * port of `RouteTrailBadge` (`components/ui/RouteTrailBadge.tsx`).
 *
 * A row that fell over on its own is struck through and marked ❌; one that
 * declined on content grounds is struck through and marked 🚫. The row that
 * answered wears neither, so a one-row trail is indistinguishable from the
 * plain badge it replaces.
 *
 * Theme authors: this list has no `qt-*` hook of its own yet; target it
 * through `[aria-label="Models tried for this reply"]`.
 */
@Component({
  selector: 'qt-route-trail-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderModelBadge],
  host: { class: 'contents' },
  template: `
    @if (rows().length > 0) {
      <ul class="flex flex-col items-center gap-0.5" aria-label="Models tried for this reply">
        @for (row of rows(); track $index) {
          <li class="inline-flex items-center gap-1">
            @if (row.outcome === 'answered') {
              <qt-provider-model-badge [provider]="row.provider" [modelName]="row.label" [size]="size()" [title]="row.title" />
            } @else {
              <span role="img" class="text-[10px] leading-none" [attr.aria-label]="row.outcomeLabel">{{ row.glyph }}</span>
              <s class="inline-flex items-center">
                <qt-provider-model-badge [provider]="row.provider" [modelName]="row.label" [size]="size()" [title]="row.title" />
              </s>
            }
          </li>
        }
      </ul>
    }
  `,
})
export class RouteTrailBadge {
  /**
   * The turn's route trail, oldest attempt first. Never empty: callers fall
   * back to a plain `qt-provider-model-badge` when there is no trail.
   */
  readonly routeTrail = input.required<RouteAttempt[]>();
  /** Badge size, passed straight through to each row's badge. */
  readonly size = input<'xs' | 'sm'>('xs');

  protected readonly rows = computed(() =>
    collapseRouteTrail(this.routeTrail()).map((row) => ({
      provider: row.provider,
      label: row.label,
      outcome: row.outcome,
      title: describeRouteAttempt(row),
      outcomeLabel: routeOutcomeLabel(row.outcome),
      glyph: row.outcome === 'answered' ? '' : ROUTE_OUTCOME_GLYPH[row.outcome],
    })),
  );
}
