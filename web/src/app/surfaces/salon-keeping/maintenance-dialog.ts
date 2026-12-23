import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { PHASE_LABELS } from '@/lib/memory/maintenance/ledger-text';
import type { MaintenancePhase, MaintenanceReport } from '@/lib/memory/maintenance/types';
import { MEMORY_CAP_BOUNDS } from '@/lib/memory/settings-defaults';
import { writeErrorText } from '@/lib/query/error-text';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { PHASE_HINTS, PICKABLE_PHASES } from '@/lib/ui/memory/maintenance-run';

import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { MaintenanceReportView, MaintenanceReportsTable } from './maintenance-report';

const EVERYONE = '__all__';

interface CharacterRow {
  id: string;
  name: string;
  demotable?: number;
  memoryCount?: number;
}

/**
 * A maintenance run asked for by hand: whose memories, which phases, a
 * rehearsal that writes nothing, or the real thing in the background. The port
 * of `MaintenanceDialog` (`components/memory/maintenance-dialog.tsx`). A
 * character's page fixes it to that character; the Maintenance settings card
 * gives none, and it offers them all. Mount it with `@if`.
 */
@Component({
  selector: 'qt-maintenance-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MaintenanceReportView, MaintenanceReportsTable, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <!-- What it holds is choices for a run, not work. -->
    <qt-modal
      title="Memory Maintenance"
      subtitle="Rehearse first, if you please: a dry run shows what each phase would do and writes not a word. The real run is queued in the background and goes ahead whatever the switches on the settings card say."
      maxWidth="3xl"
      [showCloseButton]="true"
      [dirty]="false"
      dialogClass="overflow-hidden"
      bodyClass="flex-1 min-h-0 flex flex-col"
      footerClass="qt-dialog-footer-default flex justify-end gap-2"
      (closed)="closed.emit()"
    >
      <div class="qt-dialog-body qt-dialog-body-default border-b qt-border-default space-y-4">
        @if (!characterId()) {
          <div class="space-y-1">
            <label for="maintenance-target" class="block qt-text-label">Character</label>
            <select #whose id="maintenance-target" class="qt-select w-auto" [disabled]="running() !== null" (change)="target.set(whose.value); forget()">
              <option value="" [selected]="target() === ''">Choose a character…</option>
              <option [value]="everyone" [selected]="target() === everyone">Every character</option>
              @for (character of characters(); track character.id) {
                <option [value]="character.id" [selected]="target() === character.id">{{ character.name }} ({{ character.counted }} counted)</option>
              }
            </select>
          </div>
        }

        <fieldset class="space-y-2">
          <legend class="qt-text-label mb-1">Phases</legend>
          @for (phase of phases; track phase.id) {
            <label class="flex items-start gap-3 qt-body">
              <input
                type="checkbox"
                class="qt-checkbox mt-1"
                [checked]="ticked().has(phase.id)"
                [disabled]="running() !== null"
                (change)="toggle(phase.id)"
              />
              <span>
                <span>{{ phase.label }}</span>
                <span class="block qt-text-xs qt-text-muted">{{ phase.hint }}</span>
              </span>
            </label>
          }
        </fieldset>

        @if (ticked().has('demote')) {
          <div class="space-y-1">
            <label for="maintenance-cap" class="block qt-text-label">Cap for this run</label>
            <input
              #limit
              id="maintenance-cap"
              type="number"
              step="100"
              placeholder="the configured cap"
              class="qt-input w-40"
              [min]="bounds.min"
              [max]="bounds.max"
              [value]="capTyped()"
              [disabled]="running() !== null"
              (input)="capTyped.set(limit.value); forget()"
            />
            <p class="qt-text-xs qt-text-muted">
              {{ capInvalid() ? capRange : 'Leave blank to use each character’s own cap (its override, else the global one).' }}
            </p>
          </div>
        }
        @if (rehearsalBarred()) {
          <p class="qt-text-xs qt-text-warning">Consolidation calls a model, so it can be rehearsed for one character at a time.</p>
        }
      </div>

      <!-- Focusable, so that a report longer than its room can be scrolled from the keyboard. -->
      <div class="flex-1 overflow-y-auto p-6" tabindex="0" role="group" aria-label="What the run would do">
        @if (error(); as reason) {
          <p class="qt-text-small qt-text-destructive mb-4">{{ reason }}</p>
        }
        @if (running() === 'dry') {
          <p class="qt-text-small qt-text-muted">Rehearsing…</p>
        } @else if (running() === null) {
          @if (report(); as one) {
            <qt-maintenance-report [report]="one" />
          } @else if (reports(); as many) {
            <qt-maintenance-reports-table [reports]="many" />
          } @else if (!error()) {
            <p class="qt-text-small qt-text-muted">Choose the phases, then rehearse or send for the staff.</p>
          }
        }
      </div>

      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" (click)="closed.emit()">Close</button>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="!ready() || rehearsalBarred()" (click)="run(true)">
          {{ running() === 'dry' ? 'Rehearsing…' : 'Dry run' }}
        </button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="!ready()" (click)="run(false)">
          {{ running() === 'real' ? 'Queuing…' : 'Run for real' }}
        </button>
      </ng-container>
    </qt-modal>
  `,
})
export class MaintenanceDialog {
  /** The one character to tend; without it, a choice of them, everyone included. */
  readonly characterId = input<string>();

  readonly closed = output<void>();
  /** A real run was queued. */
  readonly queued = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  protected readonly everyone = EVERYONE;
  protected readonly bounds = MEMORY_CAP_BOUNDS;
  protected readonly capRange = `Between ${MEMORY_CAP_BOUNDS.min.toLocaleString()} and ${MEMORY_CAP_BOUNDS.max.toLocaleString()}, if you please.`;
  protected readonly phases = PICKABLE_PHASES.map((id) => ({ id, label: PHASE_LABELS[id], hint: PHASE_HINTS[id] }));

  private readonly counts = injectQuery(() => ({
    queryKey: queryKeys.memories.characterMemoryCounts,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<{ characters?: CharacterRow[] }>('/api/v1/memories?action=character-memory-counts', { signal: abort }),
    enabled: !this.characterId(),
  }));
  protected readonly characters = computed(() => {
    const rows = this.counts.data()?.characters;
    return (Array.isArray(rows) ? rows : []).map(({ id, name, demotable, memoryCount }) => ({
      id,
      name,
      counted: (demotable ?? memoryCount ?? 0).toLocaleString(),
    }));
  });

  protected readonly target = linkedSignal(() => this.characterId() ?? '');
  protected readonly ticked = signal<ReadonlySet<MaintenancePhase>>(new Set(PICKABLE_PHASES));
  protected readonly capTyped = signal('');
  protected readonly running = signal<'dry' | 'real' | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly report = signal<MaintenanceReport | null>(null);
  protected readonly reports = signal<MaintenanceReport[] | null>(null);

  private readonly chosen = computed(() => PICKABLE_PHASES.filter((phase) => this.ticked().has(phase)));
  private readonly cap = computed(() => (this.capTyped().trim() === '' ? undefined : Math.floor(Number(this.capTyped()))));
  protected readonly capInvalid = computed(() => {
    const cap = this.cap();
    return cap !== undefined && !(cap >= MEMORY_CAP_BOUNDS.min && cap <= MEMORY_CAP_BOUNDS.max);
  });
  /** A rehearsal that would call the model names one character: the server refuses any other. */
  protected readonly rehearsalBarred = computed(() => this.target() === EVERYONE && this.ticked().has('consolidate'));
  protected readonly ready = computed(
    () => this.target() !== '' && this.chosen().length > 0 && !this.capInvalid() && this.running() === null,
  );

  /** The last rehearsal was of another run than the one now described. */
  protected forget(): void {
    this.report.set(null);
    this.reports.set(null);
  }

  protected toggle(phase: MaintenancePhase): void {
    this.forget();
    this.ticked.update((ticked) => {
      const next = new Set(ticked);
      if (!next.delete(phase)) next.add(phase);
      return next;
    });
  }

  protected async run(dryRun: boolean): Promise<void> {
    const everyone = this.target() === EVERYONE;
    const cap = this.cap();
    this.running.set(dryRun ? 'dry' : 'real');
    this.error.set(null);
    try {
      const data = await apiFetch<{ report?: MaintenanceReport; reports?: MaintenanceReport[]; jobIds?: string[] }>(
        '/api/v1/memories?action=maintain',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(everyone ? {} : { characterId: this.target() }),
            phases: this.chosen(),
            dryRun,
            ...(cap !== undefined && this.ticked().has('demote') ? { settings: { cap } } : {}),
          }),
        },
      );
      if (dryRun) {
        this.report.set(data.report ?? null);
        this.reports.set(data.report ? null : (data.reports ?? []));
        return;
      }
      const sent = data.jobIds?.length ?? 0;
      this.toasts.success(
        everyone
          ? `The staff have been sent round to ${sent} character${sent === 1 ? '' : 's'}; the work proceeds below stairs.`
          : 'The staff have been sent round; the work proceeds below stairs.',
      );
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.memories.maintenanceStatus });
      this.queued.emit();
      this.closed.emit();
    } catch (err) {
      const reason = writeErrorText(err, dryRun ? 'The rehearsal failed' : 'Failed to queue maintenance');
      this.error.set(reason);
      this.toasts.error(reason);
    } finally {
      this.running.set(null);
    }
  }
}
