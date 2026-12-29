import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';

import { MEMORY_SETTING_DEFAULTS } from '@/lib/memory/settings-defaults';
import { queryKeys } from '@/lib/query/keys';
import { type MemoryExtractionModeSettings } from '@/lib/schemas/settings.types';

import { CONTROLLED } from '../shared/controlled';
import { DamagedSettingNotice } from '../shared/damaged-setting-notice';
import { MemoryExtractionLimits } from './memory-extraction-limits';
import { injectMemorySettingsDocument } from './memory-settings-document';

const OTHER_PASSES: readonly { value: MemoryExtractionModeSettings['otherPass']; label: string; description: string }[] = [
  {
    value: 'hybrid',
    label: 'Hybrid (recommended)',
    description:
      'Observations of others are gathered when a conversation is folded into its summary, with only the weightiest — commitments, agreements, new standing facts — noted as they happen.',
  },
  {
    value: 'fold',
    label: 'At the fold only',
    description:
      'Observations of others are gathered solely when a conversation is folded into its summary. The thriftiest course.',
  },
  {
    value: 'turn',
    label: 'Every turn',
    description:
      'Observations of others are noted after each turn, as of old. The most thorough, and the most prone to repeating itself.',
  },
];

/**
 * The Extraction Grain card: how often a character's observations of others are
 * taken down, and how quickly it may take notes at all.
 */
@Component({
  selector: 'qt-memory-extraction-grain-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, DamagedSettingNotice, MemoryExtractionLimits],
  host: { class: 'block' },
  template: `
    @if (grain.loading()) {
      <p class="qt-text-small qt-text-muted">Loading extraction settings&hellip;</p>
    } @else {
      <div class="space-y-4">
        <p class="qt-text-small qt-text-muted">
          A character&rsquo;s notes about <em>themselves</em> are always taken as the conversation goes. Notes about <em>other</em> characters are another matter: taken every turn, they pile up into a hundred ways of saying the same thing. Choose the grain.
        </p>

        @if (grain.damaged()) {
          <qt-damaged-setting-notice [saving]="grain.saving()" (save)="grain.saveAsShown()">Until then, no new memories are taken down, and the maintenance rounds stand idle.</qt-damaged-setting-notice>
        }

        @if (grain.ready()) {
          <div class="space-y-1">
            <label for="extraction-other-pass" class="block qt-text-label">Observations of others</label>
            <select
              id="extraction-other-pass"
              class="qt-select"
              [qtValue]="grain.config().otherPass"
              [disabled]="grain.saving()"
              (qtValueChange)="grain.save({ otherPass: $any($event) })"
            >
              @for (pass of passes; track pass.value) {
                <option [value]="pass.value">{{ pass.label }}</option>
              }
            </select>
            @if (chosen(); as pass) {
              <p class="qt-text-xs qt-text-muted">{{ pass.description }}</p>
            }
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
          <div class="space-y-1">
            <label for="extraction-floor" class="block qt-text-label">Per-turn importance floor</label>
            <input
              id="extraction-floor"
              type="number"
              class="qt-input"
              min="0"
              max="1"
              step="0.05"
              [disabled]="grain.saving() || grain.config().otherPass !== 'hybrid'"
              [qtValue]="floorDraft() ?? grain.config().perTurnOtherFloor"
              (qtValueChange)="floorDraft.set($event)"
              (qtCommit)="commitFloor()"
            />
            <p class="qt-text-xs qt-text-muted">
              In hybrid mode, only observations at or above this importance are noted turn by turn.
            </p>
          </div>
          <div class="space-y-1">
            <label for="extraction-per-subject" class="block qt-text-label">Fold candidates per subject</label>
            <input
              id="extraction-per-subject"
              type="number"
              class="qt-input"
              min="1"
              step="1"
              [disabled]="grain.saving() || grain.config().otherPass === 'turn'"
              [qtValue]="perSubjectDraft() ?? grain.config().foldCandidatesPerSubject"
              (qtValueChange)="perSubjectDraft.set($event)"
              (qtCommit)="commitPerSubject()"
            />
            <p class="qt-text-xs qt-text-muted">
              At a fold, the most notes kept for any one observer and subject.
            </p>
          </div>
          </div>
        }

        @if (grain.error(); as message) {
          <p class="qt-text-small qt-text-destructive">{{ message }}</p>
        }

        <div class="pt-4 border-t qt-border-default"><qt-memory-extraction-limits /></div>
      </div>
    }
  `,
})
export class MemoryExtractionGrainCard {
  protected readonly passes = OTHER_PASSES;
  protected readonly grain = injectMemorySettingsDocument<MemoryExtractionModeSettings>({
    queryKey: queryKeys.memories.extractionModeConfig,
    url: '/api/v1/memories?action=extraction-mode-config',
    defaults: MEMORY_SETTING_DEFAULTS.extractionMode,
    noun: 'extraction settings',
  });
  protected readonly chosen = computed(() => this.passes.find((pass) => pass.value === this.grain.config().otherPass));
  /** The entries under way; null shows the number in force. */
  protected readonly floorDraft = signal<string | null>(null);
  protected readonly perSubjectDraft = signal<string | null>(null);

  protected commitFloor(): void {
    const typed = this.floorDraft();
    if (typed === null) return;
    this.floorDraft.set(null);
    // Number('') is 0, which would let every observation through.
    if (typed.trim() === '') return;
    const perTurnOtherFloor = Number(typed);
    if (!Number.isFinite(perTurnOtherFloor) || perTurnOtherFloor < 0 || perTurnOtherFloor > 1) {
      this.grain.error.set('The per-turn floor must be between 0 and 1');
    } else if (perTurnOtherFloor !== this.grain.config().perTurnOtherFloor) {
      void this.grain.save({ perTurnOtherFloor });
    }
  }

  protected commitPerSubject(): void {
    const typed = this.perSubjectDraft();
    if (typed === null) return;
    this.perSubjectDraft.set(null);
    if (typed.trim() === '') return;
    const foldCandidatesPerSubject = Number(typed);
    if (!Number.isInteger(foldCandidatesPerSubject) || foldCandidatesPerSubject < 1) {
      this.grain.error.set('Candidates per subject must be a whole number of at least 1');
    } else if (foldCandidatesPerSubject !== this.grain.config().foldCandidatesPerSubject) {
      void this.grain.save({ foldCandidatesPerSubject });
    }
  }
}
