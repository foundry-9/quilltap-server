import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { ConciergeProvenance, ConciergeState } from '@/lib/concierge/chat-override';
import type { ConciergeModeReason } from '@/lib/schemas/chat.types';
import {
  CONCIERGE_STATE_PRESENTATION,
  conciergeToneSuffix,
  describeConciergeState,
  type ConciergeStateDescription,
} from '@/lib/services/dangerous-content/concierge-state-presentation';
import { settingsCardHref } from '@/lib/settings/hrefs';

import { Tooltip, TooltipContent } from '../../ui/tooltip';

/** What a chat's Concierge state means, why it is so, and where to change it. */
@Component({
  selector: 'qt-concierge-tooltip-body',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-tooltip-body">
      <p class="qt-tooltip-title">{{ state().title }}</p>
      <p>{{ state().detail }}</p>
      @if (state().categories; as categories) {
        <div class="qt-tooltip-section">
          <p class="qt-tooltip-section-label">Categories</p>
          <p class="qt-tooltip-quote">{{ categories.join(', ') }}</p>
        </div>
      }
      <p class="qt-tooltip-hint">{{ state().hint }}</p>
    </div>
  `,
})
export class ConciergeTooltipBody {
  readonly state = input.required<ConciergeStateDescription>();
}

/**
 * The asterisk on a chat in a list whose Concierge state is not the ordinary
 * one: the port of `ConciergeMark`. A Moderated chat wears nothing.
 *
 * It cannot be focused or pinned: it sits inside a link, and a press on it
 * must follow the link. The Salon's sidebar has the same words in full.
 */
@Component({
  selector: 'qt-concierge-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConciergeTooltipBody, Tooltip, TooltipContent],
  host: { class: 'contents' },
  template: `
    @if (shown(); as mark) {
      <qt-tooltip placement="top">
        <span role="img" [attr.aria-label]="'Concierge: ' + mark.label" [class]="mark.classes">*</span>
        <ng-template qtTooltipContent><qt-concierge-tooltip-body [state]="mark.description" /></ng-template>
      </qt-tooltip>
    }
  `,
})
export class ConciergeMark {
  readonly conciergeState = input<ConciergeState | null>();
  /** Who set the state. */
  readonly conciergeSetBy = input<ConciergeProvenance>();
  readonly conciergeReason = input<ConciergeModeReason | null>();
  readonly dangerCategories = input<string[] | null>();
  /** Classes for the mark itself. */
  readonly markClass = input('');

  protected readonly shown = computed(() => {
    const state = this.conciergeState();
    if (!state || state === 'moderated') return null;
    const { label, tone } = CONCIERGE_STATE_PRESENTATION[state];
    const suffix = conciergeToneSuffix(tone);
    return {
      label,
      classes: ['qt-concierge-mark', suffix ? `qt-concierge-mark${suffix}` : '', this.markClass()].filter(Boolean).join(' '),
      description: describeConciergeState(
        state,
        { setBy: this.conciergeSetBy(), reason: this.conciergeReason() },
        this.dangerCategories() ?? undefined,
      ),
    };
  });
}

/** Said beneath a chat's Concierge choice while he is off duty everywhere: the port of `ConciergeOffDutyHint`. */
@Component({
  selector: 'qt-concierge-off-duty-hint',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `The Concierge is off duty — turn him on in <a class="qt-link" [href]="href">Settings → The Concierge</a>.`,
})
export class ConciergeOffDutyHint {
  protected readonly href = settingsCardHref('on-duty');
}
