import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { type MemoryConsolidationSettings } from '@/lib/schemas/settings.types';

import { injectConnectionProfiles } from '../../../data/profiles';
import { CONTROLLED } from '../shared/controlled';
import { type MemorySettingsDocument } from './memory-settings-document';
import { NumberSpecField, type NumberSpec } from './number-spec-field';

interface ProfileRow {
  id: string;
  name: string;
  provider: string;
  modelName?: string;
}

type NumericKey =
  | 'clusterThreshold'
  | 'tfidfClusterThreshold'
  | 'minClusterSize'
  | 'maxClusterSize'
  | 'matureAfterDays'
  | 'maxClustersPerRun'
  | 'watermark';

const FIELDS: readonly (NumberSpec & { key: NumericKey })[] = [
  { key: 'clusterThreshold', label: 'Cluster threshold', help: 'How alike two notes must be (0 to 1, by cosine) to be folded together.', min: 0, max: 1, step: 0.01, integer: false },
  { key: 'tfidfClusterThreshold', label: 'Cluster threshold (Built-in)', help: 'The same measure when the default embedding profile is the Built-in TF-IDF one, which reckons likeness far more sparingly.', min: 0, max: 1, step: 0.01, integer: false },
  { key: 'minClusterSize', label: 'Smallest cluster', help: 'Fewest notes worth a digest. Falls to two when one of them is quite old.', min: 2, step: 1, integer: true },
  { key: 'maxClusterSize', label: 'Largest cluster', help: 'Most notes put before the model in one sitting.', min: 2, step: 1, integer: true },
  { key: 'matureAfterDays', label: 'Mature after (days)', help: 'Notes younger than this are left to settle.', min: 0, step: 1, integer: false },
  { key: 'maxClustersPerRun', label: 'Clusters per run', help: 'Bounds the cost of a run; a backlog drains over several.', min: 1, step: 1, integer: true },
  { key: 'watermark', label: 'Watermark', help: 'Unconsidered active notes at which a character is queued automatically.', min: 1, step: 1, integer: true },
];

/**
 * The consolidation phase's particulars, folded away on the Maintenance card:
 * which model does it, and how alike notes must be to share a digest. The port of
 * `MemoryConsolidationParticulars`.
 */
@Component({
  selector: 'qt-memory-consolidation-particulars',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, NumberSpecField],
  host: { class: 'block' },
  template: `
    <div class="space-y-3">
      <button
        type="button"
        class="qt-text-label underline-offset-2 hover:underline"
        [attr.aria-expanded]="open()"
        (click)="open.set(!open())"
      >
        {{ open() ? '▾' : '▸' }} Consolidation particulars
      </button>

      @if (open()) {
        <div class="space-y-4">
          <div class="space-y-1">
            <label for="consolidation-profile" class="block qt-text-label">Connection profile</label>
            <select
              id="consolidation-profile"
              class="qt-select"
              [qtValue]="chosen()"
              [disabled]="consolidation().saving()"
              (qtValueChange)="consolidation().save({ connectionProfileId: $event || null })"
            >
              <option value="">The cheap LLM (default)</option>
              @if (missing()) {
                <option [value]="chosen()">(a profile that has since left the building)</option>
              }
              @for (profile of profiles.data(); track profile.id) {
                <option [value]="profile.id">
                  {{ profile.name }} ({{ profile.provider }}{{ profile.modelName ? ' • ' + profile.modelName : '' }})
                </option>
              }
            </select>
            <p class="qt-text-xs qt-text-muted">
              A capable model does this better than the cheap one, and is recommended for the first, large backfill.
            </p>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            @for (field of fields; track field.key) {
              <qt-number-spec-field
                [fieldId]="'consolidation-' + field.key"
                [spec]="field"
                [value]="consolidation().config()[field.key]"
                [disabled]="consolidation().saving()"
                (committed)="save(field.key, $event)"
                (refused)="consolidation().error.set($event)"
              />
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class MemoryConsolidationParticulars {
  readonly consolidation = input.required<MemorySettingsDocument<MemoryConsolidationSettings>>();

  protected readonly fields = FIELDS;
  protected readonly open = signal(false);
  protected readonly profiles = injectConnectionProfiles<ProfileRow>({ staleTime: Infinity });
  protected readonly chosen = computed(() => this.consolidation().config().connectionProfileId ?? '');
  protected readonly missing = computed(
    () => this.chosen() !== '' && !this.profiles.data()?.some((profile) => profile.id === this.chosen()),
  );

  protected save(key: NumericKey, value: number): void {
    void this.consolidation().save({ [key]: value });
  }
}
