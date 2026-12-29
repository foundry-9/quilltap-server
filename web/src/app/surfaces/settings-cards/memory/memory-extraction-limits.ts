import { ChangeDetectionStrategy, Component } from '@angular/core';

import { MEMORY_SETTING_DEFAULTS } from '@/lib/memory/settings-defaults';
import { queryKeys } from '@/lib/query/keys';
import { type MemoryExtractionLimits as LimitSettings } from '@/lib/schemas/settings.types';

import { CONTROLLED } from '../shared/controlled';
import { DamagedSettingNotice } from '../shared/damaged-setting-notice';
import { injectMemorySettingsDocument } from './memory-settings-document';
import { NumberSpecField, type NumberSpec } from './number-spec-field';

type LimitKey = 'maxPerHour' | 'softStartFraction' | 'softFloor';

const FIELDS: readonly (NumberSpec & { key: LimitKey })[] = [
  { key: 'maxPerHour', label: 'Notes per hour', help: 'The most new notes one character may take in an hour.', min: 1, max: 10_000, step: 1, integer: true },
  { key: 'softStartFraction', label: 'Begin choosing at', help: 'The share of the hourly limit (0 to 1) past which only weightier notes are kept.', min: 0, max: 1, step: 0.05, integer: false },
  { key: 'softFloor', label: 'Importance floor', help: 'Past that point, the least importance a new note must carry (0 to 1).', min: 0, max: 1, step: 0.05, integer: false },
];

/**
 * The rate limit on note-taking, on the Extraction Grain card: near a character's
 * hourly limit only the weightier candidates are kept, and at it none until the
 * hour rolls on.
 */
@Component({
  selector: 'qt-memory-extraction-limits',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, DamagedSettingNotice, NumberSpecField],
  host: { class: 'block' },
  template: `
    @if (limits.loading()) {
      <p class="qt-text-small qt-text-muted">Loading extraction limits&hellip;</p>
    } @else if (!limits.ready()) {
      <p class="qt-text-small qt-text-destructive">{{ limits.error() }}</p>
    } @else {
      <div class="space-y-3">
        <h3 class="qt-text-label">Rate limits</h3>
        @if (limits.damaged()) {
          <qt-damaged-setting-notice [saving]="limits.saving()" (save)="limits.saveAsShown()">Until then, no new memories are taken down, and the maintenance rounds stand idle.</qt-damaged-setting-notice>
        }
        <label class="flex items-start gap-3 qt-body">
          <input
            type="checkbox"
            class="qt-checkbox mt-1"
            [qtChecked]="limits.config().enabled"
            [disabled]="limits.saving()"
            (qtCheckedChange)="limits.save({ enabled: $event })"
          />
          <span>
            <span>Limit how quickly a character takes notes</span>
            <span class="block qt-text-xs qt-text-muted">
              A guard against a long, busy evening filling the shelves. Off by default.
            </span>
          </span>
        </label>
        <div class="grid gap-3 sm:grid-cols-3">
          @for (field of fields; track field.key) {
            <qt-number-spec-field
              [fieldId]="'extraction-limits-' + field.key"
              [spec]="field"
              [value]="limits.config()[field.key]"
              [disabled]="limits.saving() || !limits.config().enabled"
              (committed)="save(field.key, $event)"
              (refused)="limits.error.set($event)"
            />
          }
        </div>
        @if (limits.error(); as message) {
          <p class="qt-text-small qt-text-destructive">{{ message }}</p>
        }
      </div>
    }
  `,
})
export class MemoryExtractionLimits {
  protected readonly fields = FIELDS;
  protected readonly limits = injectMemorySettingsDocument<LimitSettings>({
    queryKey: queryKeys.memories.extractionLimitsConfig,
    url: '/api/v1/memories?action=extraction-limits-config',
    defaults: MEMORY_SETTING_DEFAULTS.extractionLimits,
    noun: 'extraction limits',
  });

  protected save(key: LimitKey, value: number): void {
    void this.limits.save({ [key]: value });
  }
}
