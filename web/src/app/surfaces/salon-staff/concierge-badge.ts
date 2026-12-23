import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { getConciergeProvenance, getConciergeReason, getConciergeState } from '@/lib/concierge/chat-override';
import {
  CONCIERGE_STATE_PRESENTATION,
  conciergeToneSuffix,
  describeConciergeState,
} from '@/lib/services/dangerous-content/concierge-state-presentation';

import { Icon } from '../../ui/icon';
import { Tooltip, TooltipContent } from '../../ui/tooltip';
import { SalonSession } from '../salon/salon-session';
import { ConciergeTooltipBody } from './concierge-mark';

/** The open chat's Concierge state in its header, in words; nothing for a Moderated one. */
@Component({
  selector: 'qt-concierge-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConciergeTooltipBody, Icon, Tooltip, TooltipContent],
  host: { class: 'contents' },
  template: `
    @if (shown(); as badge) {
      <qt-tooltip placement="bottom">
        <span [class]="badge.classes" role="img" [attr.aria-label]="'Concierge: ' + badge.label"
          ><qt-icon [name]="badge.icon" class="w-3 h-3" />{{ badge.label }}</span
        >
        <ng-template qtTooltipContent><qt-concierge-tooltip-body [state]="badge.description" /></ng-template>
      </qt-tooltip>
    }
  `,
})
export class ConciergeBadge {
  private readonly session = inject(SalonSession);

  protected readonly shown = computed(() => {
    const chat = this.session.chat();
    const state = getConciergeState(chat);
    if (!chat || state === 'moderated') return null;
    const { label, icon, tone } = CONCIERGE_STATE_PRESENTATION[state];
    const suffix = conciergeToneSuffix(tone);
    return {
      label,
      icon,
      classes: `qt-danger-badge${suffix ? ` qt-danger-badge${suffix}` : ''} flex-shrink-0`,
      description: describeConciergeState(
        state,
        { setBy: getConciergeProvenance(chat), reason: getConciergeReason(chat), refusalCount: chat.conciergeRefusalCount },
        chat.dangerCategories ?? undefined,
      ),
    };
  });
}
