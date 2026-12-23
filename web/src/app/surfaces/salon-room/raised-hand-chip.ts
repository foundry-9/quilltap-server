import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { describeRaisedHand } from '@/lib/ui/salon/raised-hand';

import { Icon } from '../../ui/icon';
import { Tooltip } from '../../ui/tooltip';
import { SalonSession } from '../salon/salon-session';

/**
 * Where the operator's raised hand stands, over the message box: up, being
 * weighed by a speaker, or how it was answered, until it is put away or the
 * operator speaks again. The port of `RaisedHandChip`.
 */
@Component({
  selector: 'qt-raised-hand-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip],
  host: { class: 'contents' },
  template: `
    <!-- The live region stays, so each step is announced as it changes. -->
    <div aria-live="polite">
      @if (hand(); as hand) {
        <div class="qt-chat-attachment-list mb-2">
          <div class="qt-chat-tool-result-chip" [attr.data-hand-state]="hand.kind">
            <qt-icon name="hand-raised" class="qt-chat-attachment-chip-icon qt-chat-attachment-chip-icon-info" />
            <span class="qt-text">{{ hand.label }}</span>
            @if (hand.kind !== 'asked') {
              <qt-tooltip [content]="hand.lowers ? 'Lower your hand' : 'Dismiss'">
                <button
                  type="button"
                  class="qt-chat-attachment-chip-remove"
                  [attr.aria-label]="hand.lowers ? 'Lower your hand' : 'Dismiss the raised-hand note'"
                  (click)="hand.lowers ? streams.toggleRaisedHand() : streams.dismissHandStatus()"
                >
                  <qt-icon name="close" class="w-4 h-4" />
                </button>
              </qt-tooltip>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class RaisedHandChip {
  protected readonly streams = inject(SalonSession).streams;
  protected readonly hand = computed(() => {
    const status = this.streams.handStatus();
    return status && { kind: status.kind, ...describeRaisedHand(status) };
  });
}
