import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { Message } from '@/lib/ui/salon/types';

import { SalonSession } from '../salon/salon-session';

const CATEGORY_LABELS: Record<string, string> = {
  nsfw: 'NSFW',
  violence: 'Violence',
  hate_speech: 'Hate Speech',
  self_harm: 'Self-Harm',
  illegal_activity: 'Illegal',
  disturbing: 'Disturbing',
};

/**
 * What the Concierge flagged a line for, where it was sent instead, and the
 * button that lifts the flags; they stay, struck through, as the record. The
 * port of `DangerFlagBadge`.
 */
@Component({
  selector: 'qt-danger-flag-badges',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (flags().length > 0) {
      <div class="flex items-center gap-1.5 flex-wrap mt-1">
        @for (flag of flags(); track $index) {
          <span
            class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded qt-text-label-xs"
            [class]="flag.userOverridden ? 'qt-bg-muted qt-text-secondary line-through' : 'qt-bg-warning/10 qt-text-warning'"
            [title]="'Score: ' + flag.score.toFixed(2) + (flag.wasRerouted ? ' (rerouted)' : '')"
            >{{ labels[flag.category] || flag.category }}</span
          >
        }
        @if (rerouted(); as desk) {
          <span
            class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs qt-bg-info/10 qt-text-info"
            [title]="'Rerouted to ' + desk.reroutedProvider + '/' + desk.reroutedModel"
            >Rerouted</span
          >
        }
        @if (standing()) {
          <button
            type="button"
            class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs qt-bg-muted qt-text-secondary qt-hover-accent cursor-pointer"
            title="Mark as not dangerous"
            (click)="session.overrideDangerFlag(message().id)"
          >
            Not Dangerous
          </button>
        }
      </div>
    }
  `,
})
export class DangerFlagBadges {
  readonly message = input.required<Message>();
  protected readonly session = inject(SalonSession);
  protected readonly labels = CATEGORY_LABELS;
  protected readonly flags = computed(() => this.message().dangerFlags ?? []);
  protected readonly standing = computed(() => this.flags().some((flag) => !flag.userOverridden));
  protected readonly rerouted = computed(() => this.flags().find((flag) => flag.wasRerouted && flag.reroutedProvider));
}
