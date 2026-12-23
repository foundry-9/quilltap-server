import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { type MemoryConsolidationSettings, type MemoryMaintenanceSettings } from '@/lib/schemas/settings.types';

import { CONTROLLED } from '../shared/controlled';
import { HintedSwitch } from './hinted-switch';
import { type MemorySettingsDocument } from './memory-settings-document';

/**
 * The automatic rounds: the master switch, one per phase, and how long the
 * archive keeps what has been superseded. The port of `PhaseSwitches`
 * (`components/tools/memory-maintenance-card.tsx`).
 */
@Component({
  selector: 'qt-memory-phase-switches',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, HintedSwitch],
  host: { class: 'block' },
  template: `
    <div class="space-y-3">
      <qt-hinted-switch
        label="Enable automatic maintenance"
        hint="A daily round, and a visit whenever a character nears the cap. Off by default — read the limits below first."
        [checked]="rounds().enabled"
        [disabled]="busy()"
        (toggled)="maintenance().save({ enabled: $event })"
      />
      <div class="pl-7 space-y-3">
        <qt-hinted-switch
          label="Fold near-duplicates"
          hint="Notes that say the same thing about the same occasion are folded into the sturdiest of them, stray details kept as footnotes. No model is consulted."
          [checked]="rounds().phases.foldNearDuplicates"
          [disabled]="busy() || !rounds().enabled"
          (toggled)="setPhase('foldNearDuplicates', $event)"
        />
        <qt-hinted-switch
          label="Consolidate"
          hint="Once a day, and whenever a character’s unconsidered notes pass the watermark, a model folds clusters of related notes into digests and the originals go to the archive. Has its own switch, as it costs model calls."
          [checked]="digests().enabled"
          [disabled]="busy()"
          (toggled)="consolidation().save({ enabled: $event })"
        />
        <qt-hinted-switch
          label="Demote over the cap"
          hint="Past the cap, the least protected notes — old, unreinforced, unlinked, unconsulted — go to the archive first. Nothing is destroyed."
          [checked]="rounds().phases.demote"
          [disabled]="busy() || !rounds().enabled"
          (toggled)="setPhase('demote', $event)"
        />
        <qt-hinted-switch
          label="Retire old archive notes"
          hint="Superseded archive notes older than the retention window below are let go for good."
          [checked]="rounds().phases.retire"
          [disabled]="busy() || !rounds().enabled"
          (toggled)="setPhase('retire', $event)"
        />
        <div class="flex flex-wrap items-center gap-3 pl-7">
          <label class="qt-text-small qt-text-muted" for="maintenance-retention">Archive retention</label>
          <input
            id="maintenance-retention"
            type="number"
            min="1"
            step="1"
            placeholder="never"
            class="qt-input w-28"
            [disabled]="busy()"
            [qtValue]="retention() ?? digests().coldRetentionDays ?? ''"
            (qtValueChange)="retention.set($event)"
            (qtCommit)="commitRetention()"
          />
          <span class="qt-text-small qt-text-muted">days (blank keeps them forever)</span>
        </div>
        <p class="qt-text-xs qt-text-muted">
          The Commonplace files in each vault are refreshed after every consolidation. Hand-written notes and digests are never folded, demoted or let go by any of this.
        </p>
      </div>
    </div>
  `,
})
export class MemoryPhaseSwitches {
  readonly maintenance = input.required<MemorySettingsDocument<MemoryMaintenanceSettings>>();
  readonly consolidation = input.required<MemorySettingsDocument<MemoryConsolidationSettings>>();

  protected readonly rounds = computed(() => this.maintenance().config());
  protected readonly digests = computed(() => this.consolidation().config());
  protected readonly busy = computed(() => this.maintenance().saving() || this.consolidation().saving());
  /** The retention under way; null shows the one in force. */
  protected readonly retention = signal<string | null>(null);

  protected setPhase(phase: keyof MemoryMaintenanceSettings['phases'], on: boolean): void {
    void this.maintenance().save({ phases: { ...this.rounds().phases, [phase]: on } });
  }

  protected commitRetention(): void {
    const typed = this.retention()?.trim();
    if (typed === undefined) return;
    this.retention.set(null);
    const coldRetentionDays = typed === '' ? null : Number(typed);
    if (coldRetentionDays !== null && (!Number.isInteger(coldRetentionDays) || coldRetentionDays < 1)) {
      this.consolidation().error.set('Archive retention must be a whole number of days, or blank for never');
    } else if (coldRetentionDays !== this.digests().coldRetentionDays) {
      void this.consolidation().save({ coldRetentionDays });
    }
  }
}
