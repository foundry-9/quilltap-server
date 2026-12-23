import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { HistorySettingsSchema } from '@/lib/schemas/settings.types';

import { injectConnectionProfiles } from '../../../data/profiles';
import { CONTROLLED } from '../shared/controlled';
import { InstanceNumberSetting } from '../shared/instance-number-setting';
import { injectInstanceSetting } from '../shared/instance-setting';

interface ProfileRow {
  id: string;
  name: string;
  provider: string;
  modelName?: string;
}

/**
 * The Running History card: the engine that drafts sweeps, scene closes and
 * standing facts; the soft cap on each history's standing facts; and how many
 * entries an opening recap carries. Each control sends its own field only. The
 * port of `HistorySettings` (`components/settings/history/`).
 */
@Component({
  selector: 'qt-running-history-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, InstanceNumberSetting],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      @if (!engine.isLoading()) {
        <div class="space-y-2">
          <label for="history-engine" class="qt-text-label block">Drafting profile</label>
          <p class="qt-text-small qt-text-muted">
            The model that reads the day&rsquo;s conversations for each history, drafts a closed scene&rsquo;s items, and proposes changes to the standing facts. Left to its own devices, each conversation is read by its own main engine.
          </p>
          <select
            id="history-engine"
            class="qt-select w-full max-w-md"
            [qtValue]="chosen()"
            [disabled]="engine.saving() || profiles.isLoading()"
            (qtValueChange)="engine.save({ profileId: $event || null })"
          >
            <option value="">Each chat&rsquo;s own profile</option>
            @if (missing()) {
              <option [value]="chosen()">(a profile that has since left the building)</option>
            }
            @for (profile of profiles.data(); track profile.id) {
              <option [value]="profile.id">
                {{ profile.name }} ({{ profile.provider }}{{ profile.modelName ? ' • ' + profile.modelName : '' }})
              </option>
            }
          </select>
        </div>
      }
      <qt-instance-number-setting
        url="/api/v1/settings/history"
        field="standingFactsCapWords"
        label="Keep each history’s standing facts under"
        unit="words"
        inputId="history-standing-cap"
        loadingText="Consulting the archivist&hellip;"
        loadFailure="Failed to load the history settings"
        saveFailure="Failed to save the history settings"
        saved="Standing facts cap saved"
        [queryKey]="key"
        [fallback]="defaults.standingFactsCapWords"
        [min]="cap.minValue ?? 100"
        [max]="cap.maxValue ?? undefined"
      >
        <ng-container intro>
          Each history keeps a short file of what is true now, and every character in its scope carries that file in every prompt. Proposed changes are asked to stay under this length, and the history card raises an eyebrow when they do not.
        </ng-container>
        <ng-container footnote>
          A soft cap: nothing is cut when a file runs long, but the prompt&rsquo;s overall ceiling may trim it.
        </ng-container>
      </qt-instance-number-setting>
      <qt-instance-number-setting
        url="/api/v1/settings/history"
        field="recentEntries"
        label="Show up to"
        unit="recent entries"
        inputId="history-recent-entries"
        loadingText="Consulting the archivist&hellip;"
        loadFailure="Failed to load the history settings"
        saveFailure="Failed to save the history settings"
        saved="Recent History length saved"
        [queryKey]="key"
        [fallback]="defaults.recentEntries"
        [min]="recent.minValue ?? 0"
        [max]="recent.maxValue ?? undefined"
      >
        <ng-container intro>
          At the start of a conversation, each character is shown the newest entries from the histories they share, so they arrive knowing the latest news. Zero leaves the list out.
        </ng-container>
        <ng-container footnote>
          Entries filed together by one sweep or one closed scene count as one.
        </ng-container>
      </qt-instance-number-setting>
    </div>
  `,
})
export class RunningHistoryCard {
  protected readonly key = queryKeys.settings.history;
  protected readonly defaults = HistorySettingsSchema.parse({});
  protected readonly cap = HistorySettingsSchema.shape.standingFactsCapWords.unwrap();
  protected readonly recent = HistorySettingsSchema.shape.recentEntries.unwrap();
  protected readonly profiles = injectConnectionProfiles<ProfileRow>({ staleTime: Infinity });
  protected readonly engine = injectInstanceSetting<{ profileId?: string | null }>({
    queryKey: queryKeys.settings.history,
    url: '/api/v1/settings/history',
    saved: 'The record-keeper’s engine is saved',
    failed: (error) => apiErrorMessage(error, 'Failed to save the history settings'),
  });
  protected readonly chosen = computed(() => this.engine.data()?.profileId ?? '');
  protected readonly missing = computed(
    () =>
      !this.profiles.isLoading() &&
      this.chosen() !== '' &&
      !this.profiles.data()?.some((profile) => profile.id === this.chosen()),
  );
}
