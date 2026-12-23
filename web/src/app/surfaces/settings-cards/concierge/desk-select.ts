import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { profileLabel, type ProfileLike } from '@/lib/ui/settings/concierge-settings';

import { CONTROLLED } from '../shared/controlled';

/**
 * One of the uncensored desk's profiles: a select of those marked
 * uncensored-compatible, with a stored choice that no longer is still shown and
 * said to be so. The port of `DeskSelect`
 * (`components/settings/concierge-settings/UncensoredDeskCard.tsx`).
 */
@Component({
  selector: 'qt-desk-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: { class: 'block' },
  template: `
    <div class="space-y-1">
      <label class="block qt-text-label" [attr.for]="selectId()">{{ label() }}</label>
      <select
        class="qt-select"
        [id]="selectId()"
        [qtValue]="value() || ''"
        [disabled]="disabled()"
        (qtValueChange)="chosen.emit($event || null)"
      >
        <option value="">{{ emptyLabel() }}</option>
        @for (profile of profiles(); track profile.id) {
          <option [value]="profile.id">{{ lineOf(profile) }}</option>
        }
      </select>
      <p class="qt-text-small">{{ help() }}</p>
    </div>
  `,
})
export class DeskSelect {
  readonly selectId = input.required<string>();
  readonly label = input.required<string>();
  readonly help = input.required<string>();
  readonly value = input<string | null | undefined>(null);
  readonly profiles = input.required<readonly ProfileLike[]>();
  /** The profiles marked uncensored-compatible. */
  readonly compatibleIds = input.required<ReadonlySet<string>>();
  /** What no choice means. */
  readonly emptyLabel = input.required<string>();
  readonly disabled = input(false);
  readonly chosen = output<string | null>();

  protected lineOf(profile: ProfileLike): string {
    const mark = this.compatibleIds().has(profile.id) ? '' : ' — not marked uncensored-compatible';
    return profileLabel(profile) + mark;
  }
}
