import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';

import { MEMORY_SETTING_DEFAULTS } from '@/lib/memory/settings-defaults';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { type MemoryConsolidationSettings, type MemoryMaintenanceSettings } from '@/lib/schemas/settings.types';

import { DamagedSettingNotice } from '../shared/damaged-setting-notice';
import { SettingsCardPart } from '../shared/settings-card-part';
import { MemoryCapSettings, type CharacterCount } from './memory-cap-settings';
import { MemoryConsolidationParticulars } from './memory-consolidation-particulars';
import { MemoryMaintenanceLedger } from './memory-maintenance-ledger';
import { MemoryPhaseSwitches } from './memory-phase-switches';
import { injectMemorySettingsDocument } from './memory-settings-document';
import { injectQuery } from '@tanstack/angular-query';

interface CountRow {
  id: string;
  name: string;
  memoryCount?: number;
  demotable?: number;
  protected?: number;
}

/**
 * The Maintenance card: the one job that tends characters' memories. Its
 * automatic rounds by phase, the cap, the consolidation particulars, a run by
 * hand (L7's `qt-maintenance-dialog`) and the ledger.
 */
@Component({
  selector: 'qt-memory-maintenance-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DamagedSettingNotice, MemoryCapSettings, MemoryConsolidationParticulars, MemoryMaintenanceLedger, MemoryPhaseSwitches, SettingsCardPart],
  host: { class: 'block' },
  template: `
    @if (maintenance.loading() || consolidation.loading() || counts.isLoading()) {
      <p class="qt-text-small qt-text-muted">Loading maintenance settings&hellip;</p>
    } @else {
      <div class="space-y-6">
        <p class="qt-text-small qt-text-muted">
          One round of the household staff tends each character&rsquo;s memories, in a fixed order: repetitions are folded together, related notes are consolidated into digests, anything over the cap goes to the archive, and superseded archive notes past their retention are let go. Archived notes are not lost: they stay on the shelf, still guard against repeats, and return to active duty if the world asks for them again.
        </p>

        @if (maintenance.damaged()) {
          <qt-damaged-setting-notice [saving]="maintenance.saving()" (save)="maintenance.saveAsShown()">Until then, no new memories are taken down, and the maintenance rounds stand idle.</qt-damaged-setting-notice>
        }
        @if (consolidation.damaged()) {
          <qt-damaged-setting-notice [saving]="consolidation.saving()" (save)="consolidation.saveAsShown()">Until then, no new memories are taken down, and the maintenance rounds stand idle.</qt-damaged-setting-notice>
        }

        @if (maintenance.ready() && consolidation.ready()) {
          <section class="space-y-3">
            <h3 class="qt-text-label">Automatic rounds</h3>
            <qt-memory-phase-switches [maintenance]="maintenance" [consolidation]="consolidation" />
          </section>

          <section class="space-y-3 pt-4 border-t qt-border-default">
            <h3 class="qt-text-label">The cap</h3>
            <p class="qt-text-small qt-text-muted">
              Only extracted notes in active service count. Maintenance calls when a character reaches nine-tenths of it.
            </p>
            <qt-memory-cap-settings [maintenance]="maintenance" [characters]="characters()" />
          </section>

          <section class="space-y-3 pt-4 border-t qt-border-default">
            <qt-memory-consolidation-particulars [consolidation]="consolidation" />
          </section>
        }

        <section class="space-y-3 pt-4 border-t qt-border-default">
          <h3 class="qt-text-label">Run now</h3>
          <div class="flex flex-wrap items-center gap-3">
            <button type="button" class="qt-button qt-button-secondary" (click)="running.set(true)">
              Run maintenance&hellip;
            </button>
            <span class="qt-text-small qt-text-muted">One character or every one, any phases, with a dry run first.</span>
          </div>
        </section>

        <section class="space-y-3 pt-4 border-t qt-border-default">
          <h3 class="qt-text-label">The ledger</h3>
          <qt-memory-maintenance-ledger [characters]="characters()" />
        </section>

        @if (maintenance.error(); as message) {
          <p class="qt-text-small qt-text-destructive">{{ message }}</p>
        }
        @if (consolidation.error(); as message) {
          <p class="qt-text-small qt-text-destructive">{{ message }}</p>
        }

        @if (running()) {
          <qt-settings-card-part
            part="maintenanceDialog"
            (said)="running.set(false)"
          />
        }
      </div>
    }
  `,
})
export class MemoryMaintenanceCard {
  protected readonly maintenance = injectMemorySettingsDocument<MemoryMaintenanceSettings>({
    queryKey: queryKeys.memories.maintenanceConfig,
    url: '/api/v1/memories?action=maintenance-config',
    defaults: MEMORY_SETTING_DEFAULTS.maintenance,
    noun: 'maintenance settings',
  });
  protected readonly consolidation = injectMemorySettingsDocument<MemoryConsolidationSettings>({
    queryKey: queryKeys.memories.consolidationConfig,
    url: '/api/v1/memories?action=consolidation-config',
    defaults: MEMORY_SETTING_DEFAULTS.consolidation,
    noun: 'consolidation settings',
  });
  /** Whether the run dialog is open. */
  protected readonly running = signal(false);

  /** Names for the ledger and the overrides: a failed read leaves both empty rather than the card. */
  protected readonly counts = injectQuery(() => ({
    queryKey: queryKeys.memories.characterMemoryCounts,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<{ characters?: unknown }>('/api/v1/memories?action=character-memory-counts', { signal: abort }),
  }));
  protected readonly characters = computed<CharacterCount[]>(() => {
    const rows = this.counts.data()?.characters;
    return (Array.isArray(rows) ? (rows as CountRow[]) : []).map((row) => ({
      id: row.id,
      name: row.name,
      demotable: row.demotable ?? row.memoryCount ?? 0,
      protected: row.protected ?? 0,
    }));
  });
}
