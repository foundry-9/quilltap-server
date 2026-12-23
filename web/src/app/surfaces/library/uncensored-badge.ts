import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { GenerationModeration } from '@/lib/schemas/mount-index.types';

import { Icon } from '../../ui/icon';

// Every value but `moderated` means an uncensored profile drew the picture
// (`isUncensoredGeneration`, whose module the browser cannot load).
const DETAIL: Record<Exclude<GenerationModeration, 'moderated'>, string> = {
  'uncensored-profile': 'Painted by an uncensored studio of your own choosing',
  'uncensored-routed': 'Sent round to the uncensored studio by the Concierge before the brush was lifted',
  'uncensored-failover': 'The house painter declined; the uncensored studio took up the brush instead',
};

/**
 * The mark on a picture an uncensored profile drew: the port of
 * `UncensoredBadge` (`components/images/UncensoredBadge.tsx`).
 *
 * Every gallery draws this one component from the entry's
 * `generationModeration`, which the server fills in by content hash. It draws
 * nothing for a moderated or unknown picture. The caller positions it with
 * `badgeClass` (`absolute top-1 left-1`).
 */
@Component({
  selector: 'qt-uncensored-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (detail(); as words) {
      <span class="qt-uncensored-badge" [class]="badgeClass()" [attr.title]="words" [attr.data-generation-moderation]="moderation()">
        <qt-icon name="alert-triangle" class="w-3 h-3" />
        <span>Uncensored</span>
        <span class="sr-only">: {{ words }}</span>
      </span>
    }
  `,
})
export class UncensoredBadge {
  readonly moderation = input.required<GenerationModeration | null | undefined>();
  /** Positioning classes from the caller. */
  readonly badgeClass = input('');

  protected readonly detail = computed(() => {
    const moderation = this.moderation();
    return moderation && moderation !== 'moderated' ? DETAIL[moderation] : null;
  });
}
