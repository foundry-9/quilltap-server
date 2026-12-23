import { ChangeDetectionStrategy, Component, computed, linkedSignal } from '@angular/core';

import { browserTimeZone, isKnownTimeZone, supportedTimeZones } from '@/lib/ui/settings/card-fields';

import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

/**
 * The Time Zone card: the zone a chat keeps when it names none of its own. Empty
 * means the server's. The port of `TimeZoneSettings`.
 */
@Component({
  selector: 'qt-time-zone-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <div class="space-y-2">
          <label class="block qt-text-label" [attr.for]="id">Default time zone</label>
          <p class="qt-text-small">
            The clock every chat keeps unless it names a zone of its own: message timestamps, the dates the Commonplace Book reckons by, and exported transcripts. Leave it empty and the house falls back upon the server&rsquo;s own clock.
          </p>
          <div class="flex gap-2">
            <input
              type="text"
              class="qt-input flex-1"
              [id]="id"
              [attr.list]="id + '-options'"
              [placeholder]="here ?? 'e.g., America/New_York'"
              [disabled]="saving()"
              [attr.aria-invalid]="invalid()"
              [attr.aria-describedby]="id + '-status'"
              [qtValue]="draft()"
              (qtValueChange)="draft.set($event)"
              (qtCommit)="commit(draft())"
            />
            <button
              type="button"
              class="qt-button-secondary whitespace-nowrap"
              title="Use the time zone this browser reports"
              [disabled]="saving()"
              (click)="detect()"
            >
              Detect
            </button>
            @if (saved() !== '') {
              <button
                type="button"
                class="qt-button-secondary whitespace-nowrap"
                title="Clear the default and use the server's time zone"
                [disabled]="saving()"
                (click)="fill('')"
              >
                Clear
              </button>
            }
          </div>
          <datalist [id]="id + '-options'">
            @for (zone of zones; track zone) {
              <option [value]="zone"></option>
            }
          </datalist>
          <p [id]="id + '-status'" [class]="invalid() ? 'qt-text-xs qt-text-danger' : 'qt-text-xs qt-text-secondary'">
            {{ status() }}
          </p>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class TimeZoneCard extends ChatSettingsCard {
  protected readonly id = fieldId();
  protected readonly here = browserTimeZone();
  protected readonly zones = supportedTimeZones();
  protected readonly saved = computed(() => this.row()?.timezone ?? '');
  /** What is being typed; it starts again only when what is stored changes. */
  protected readonly draft = linkedSignal(() => this.saved());
  protected readonly invalid = computed(() => this.draft().trim() !== '' && !isKnownTimeZone(this.draft().trim()));
  protected readonly status = computed(() => {
    if (this.invalid()) {
      return 'That is not a time zone this house recognises. Choose one from the list, such as America/New_York.';
    }
    return this.saved()
      ? `Keeping time by ${this.saved()}.`
      : 'No default set. Chats keep the server’s time unless they name their own.';
  });

  /** Save on leaving the field, so a half-typed zone is never sent. */
  protected commit(next: string): void {
    const value = next.trim();
    if (value === this.saved() || (value !== '' && !isKnownTimeZone(value))) return;
    void this.edits.set('timezone', value === '' ? null : value);
  }

  protected detect(): void {
    const detected = browserTimeZone();
    if (detected) this.fill(detected);
  }

  protected fill(value: string): void {
    this.draft.set(value);
    this.commit(value);
  }
}
