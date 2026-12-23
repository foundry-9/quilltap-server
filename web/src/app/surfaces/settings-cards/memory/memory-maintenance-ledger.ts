import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { PHASE_LABELS, REASON_TEXT, summaryLine, when, type LedgerStatus } from '@/lib/memory/maintenance/ledger-text';
import { MAINTENANCE_PHASES } from '@/lib/memory/maintenance/types';
import { readErrorText } from '@/lib/query/error-text';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectQuery } from '@tanstack/angular-query';

/** One character's entry, in the words it is shown in. */
function asEntry({ characterId, lastRun, lastSummary, lastDemotion }: LedgerStatus, name: string) {
  return {
    id: characterId,
    name,
    lastRun: lastSummary
      ? `last ${lastSummary.dryRun ? 'rehearsal' : 'run'} ${when(lastSummary.finishedAt)} (${REASON_TEXT[lastSummary.reason]})`
      : null,
    summary: lastSummary ? summaryLine(lastSummary) : null,
    phases: MAINTENANCE_PHASES.map((phase) => {
      const run = lastRun[phase];
      return { label: PHASE_LABELS[phase], text: run ? `${when(run.at)} · ${REASON_TEXT[run.reason]}` : 'never' };
    }),
    demotion: lastDemotion && !lastDemotion.effective ? lastDemotion : null,
  };
}

/**
 * The maintenance ledger: per character, when each phase last ran and why, and
 * what the last run did. The `memories` realtime topic refreshes it after a run.
 * The port of `MemoryMaintenanceLedger`.
 */
@Component({
  selector: 'qt-memory-maintenance-ledger',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  host: { class: 'block' },
  template: `
    @if (query.isLoading()) {
      <p class="qt-text-small qt-text-muted">Opening the ledger&hellip;</p>
    } @else if (failure(); as message) {
      <p class="qt-text-small qt-text-destructive">{{ message }}</p>
    } @else if (entries().length === 0) {
      <p class="qt-text-small qt-text-muted">
        The ledger is blank: no round has been recorded since the house last opened its doors.
      </p>
    } @else {
      <div class="space-y-3">
        @for (entry of entries(); track entry.id) {
          <div class="qt-card space-y-2">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <p class="qt-text-label">{{ entry.name }}</p>
              @if (entry.lastRun) {
                <p class="qt-text-xs qt-text-muted">{{ entry.lastRun }}</p>
              }
            </div>
            @if (entry.summary) {
              <p class="qt-text-small">{{ entry.summary }}</p>
            }
            <ul class="grid gap-x-4 gap-y-1 sm:grid-cols-2">
              @for (phase of entry.phases; track phase.label) {
                <li class="qt-text-xs flex justify-between gap-2">
                  <span class="qt-text-muted">{{ phase.label }}</span>
                  <span>{{ phase.text }}</span>
                </li>
              }
            </ul>
            @if (entry.demotion; as demotion) {
              <p class="qt-text-xs" [class]="demotion.excess === 0 ? 'qt-text-muted' : 'qt-text-warning'">
                {{ demotion.excess === 0 ? withinCap : tooLittle }}
              </p>
            }
          </div>
        }
      </div>
    }
  `,
})
export class MemoryMaintenanceLedger {
  /** Whose memories the entries are, for their names. */
  readonly characters = input.required<readonly { id: string; name: string }[]>();

  protected readonly withinCap = 'Within the cap at the last demotion; automatic demotion looks again in an hour.';
  protected readonly tooLittle =
    'The last demotion moved too little of the excess to be worth repeating at once; automatic demotion rests for an hour after such a round.';

  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.memories.maintenanceStatus,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ ledger?: LedgerStatus[] }>('/api/v1/memories?action=maintenance-status', { signal }),
  }));
  protected readonly failure = computed(() => {
    const error = this.query.error();
    return error ? readErrorText(error, 'Failed to read the maintenance ledger') : null;
  });
  protected readonly entries = computed(() => {
    const names = new Map(this.characters().map((character) => [character.id, character.name]));
    return (this.query.data()?.ledger ?? [])
      .filter((entry) => entry.lastSummary || Object.keys(entry.lastRun).length > 0)
      .map((entry) => asEntry(entry, names.get(entry.characterId) ?? entry.characterId.slice(0, 8)));
  });
}
