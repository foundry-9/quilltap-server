import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';

import { queryKeys } from '@/lib/query/keys';
import { type AutoLockSettings } from '@/lib/ui/settings/chat-settings-options';

import { injectChatSettings, injectChatSettingsMutation } from '../../../data/chat-settings';
import { draftOf } from '../../../data/draft';
import { injectUnlockState } from '../../../data/instance-ready';
import { WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';
import { QueryClient } from '@tanstack/angular-query';

const DEFAULT_AUTO_LOCK: AutoLockSettings = { enabled: false, idleMinutes: 15 };

/**
 * The Auto-Lock card: lock the app after a stretch of idleness. It works only
 * behind a passphrase, and follows one being set or removed on the card above.
 */
@Component({
  selector: 'qt-auto-lock-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    @if (hasPassphrase() === null) {
      <div class="flex items-center justify-center py-4">
        <div class="qt-text-muted text-sm">Loading...</div>
      </div>
    } @else if (!hasPassphrase()) {
      <div class="space-y-3">
        <p class="qt-text-small qt-text-muted">
          Auto-lock requires a passphrase to be set. Without one, there is nothing to lock behind, rather like installing a deadbolt on a door that has no frame. Set a passphrase under &ldquo;Encryption Passphrase&rdquo; above, then return here.
        </p>
      </div>
    } @else {
      <qt-with-chat-settings>
        <ng-template qtChatSettingsLoaded>
          <div class="space-y-4">
            <label class="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                class="qt-checkbox"
                [qtChecked]="config().enabled"
                [disabled]="writer.saving()"
                (qtCheckedChange)="save({ enabled: $event })"
              />
              <span class="qt-text-small">Automatically lock after idle period</span>
            </label>

            @if (config().enabled) {
              <div class="flex items-center gap-2">
                <label class="qt-text-small" [attr.for]="id">Lock after</label>
                <input
                  type="number"
                  min="1"
                  class="qt-input w-20 p-1 text-center"
                  [id]="id"
                  [disabled]="writer.saving()"
                  [qtValue]="minutes.value()"
                  (qtValueChange)="minutes.set($event)"
                  (qtCommit)="commitMinutes()"
                  enterCommits
                />
                <span class="qt-text-small">minutes of inactivity</span>
              </div>
            }

            @if (saved()) {
              <p class="qt-text-xs qt-text-success">Settings saved</p>
            }
          </div>
        </ng-template>
      </qt-with-chat-settings>
    }
  `,
})
export class AutoLockCard {
  private readonly queryClient = inject(QueryClient);
  private readonly unlock = injectUnlockState();
  private readonly row = injectChatSettings();
  private savedTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly id = fieldId();
  /** Whether there is anything to lock behind; null until the server has said. */
  protected readonly hasPassphrase = computed(() => {
    const state = this.unlock.data();
    return state ? (state.hasUserPassphrase ?? false) : null;
  });
  protected readonly config = computed<AutoLockSettings>(() => ({
    ...DEFAULT_AUTO_LOCK,
    ...this.row.data()?.autoLockSettings,
  }));
  /** Typed into and saved on blur; a refetch meanwhile leaves it alone. */
  protected readonly minutes = draftOf(() => String(this.config().idleMinutes));
  /** For a moment after a save. */
  protected readonly saved = signal(false);
  protected readonly writer = injectChatSettingsMutation({
    onSaved: () => {
      this.saved.set(true);
      clearTimeout(this.savedTimer);
      this.savedTimer = setTimeout(() => this.saved.set(false), 2000);
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.system.unlock });
    },
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.savedTimer));
  }

  protected save(change: Partial<AutoLockSettings>): void {
    void this.writer.save(
      { autoLockSettings: change },
      { failure: 'Failed to save auto-lock settings', defaults: { autoLockSettings: DEFAULT_AUTO_LOCK } },
    );
  }

  protected commitMinutes(): void {
    const idleMinutes = Number.parseInt(this.minutes.value(), 10);
    if (Number.isNaN(idleMinutes) || idleMinutes < 1) {
      this.minutes.set(String(this.config().idleMinutes));
    } else if (idleMinutes !== this.config().idleMinutes) {
      this.save({ idleMinutes });
    }
  }
}
