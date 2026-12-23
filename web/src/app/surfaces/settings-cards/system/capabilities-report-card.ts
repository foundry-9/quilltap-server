import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { formatDateTime } from '@/lib/format-time';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { ALMANACK_PHASES, ALMANACK_TITLE } from '@/lib/tools/almanack/phases';
import { formatBytes } from '@/lib/utils/format-bytes';

import { DialogService } from '../../../ui/dialog.service';
import { Icon } from '../../../ui/icon';
import { ProgressBar, type ProgressSegment } from '../../../ui/progress-bar';
import { ToastService } from '../../../ui/toast.service';
import { AlmanackReportDialog, reportDownloadHref } from './almanack-report-dialog';
import { AlmanackRun, type ShownReport } from './almanack-run';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

interface ReportRow {
  id: string;
  filename: string;
  createdAt: string;
  size: number;
}

/** A typical run, with warm caches. Each phase's share of it is the manifest's own estimate. */
const TYPICAL_RUN_MS = 30_000;

const SEGMENTS: readonly ProgressSegment[] = ALMANACK_PHASES.map((phase) => ({
  key: phase.key,
  // The trailing ellipsis reads well in a status line and badly under a bar.
  label: phase.label.replace(/…$/, ''),
  estimatedDurationMs: Math.round(phase.estimatedShare * TYPICAL_RUN_MS),
}));

/**
 * The Almanack's card: compile a report of the whole instance, watch it by
 * phases, and read, fetch or burn an earlier one. The run itself is
 * `AlmanackRun`'s, so folding the card does not lose it. The port of
 * `CapabilitiesReportCard` (`components/tools/capabilities-report-card.tsx`).
 */
@Component({
  selector: 'qt-capabilities-report-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AlmanackReportDialog, Icon, ProgressBar],
  host: { class: 'block' },
  template: `
    <div class="qt-card p-6">
      <div class="flex items-start gap-4 mb-6">
        <div class="flex-1">
          <h2 class="qt-heading-2 qt-text mb-1">{{ title }}</h2>
          <p class="qt-text-small">
            A compendium of the establishment — every cog, ledger and shelf, catalogued
          </p>
        </div>
        <div class="flex-shrink-0 qt-text-brand"><qt-icon name="file" class="w-8 h-8" /></div>
      </div>

      @if (run.state().error; as message) {
        <div class="qt-bg-destructive/10 border qt-border-destructive qt-text-destructive px-4 py-3 rounded mb-4">
          {{ message }}
        </div>
      }

      <div class="mb-6">
        <button
          type="button"
          class="qt-button qt-button-primary w-full flex items-center justify-center gap-2"
          [disabled]="run.state().running"
          (click)="run.start()"
        >
          <qt-icon name="file" class="w-5 h-5" />
          {{ run.state().running ? 'Compiling the Almanack…' : 'Compile the Almanack' }}
        </button>

        @if (run.state().running) {
          <div class="mt-3">
            <!-- Before the first phase arrives there is no honest width to draw, so the bar slides. -->
            <qt-progress-bar
              [segments]="segments"
              [currentKey]="run.state().currentPhase"
              [startedAt]="run.state().startedAt"
              [indeterminate]="run.state().currentPhase === null"
            />
            @if (run.state().phaseLabel; as phase) {
              <p class="qt-text-small mt-2">{{ phase }}</p>
            }
          </div>
        }
      </div>

      <div>
        <h3 class="qt-heading-4 qt-text mb-3">Previous Editions</h3>
        @if (query.isLoading() && !run.state().running) {
          <div class="text-center py-6 qt-text-secondary">
            <div class="qt-spinner h-6 w-6 mx-auto mb-2 animate-spin rounded-full"></div>
            Loading reports...
          </div>
        } @else if (reports().length === 0) {
          <div class="qt-card p-6 text-center">
            <qt-icon name="file" class="w-12 h-12 mx-auto mb-3 qt-text-secondary/50" />
            <p class="qt-text-small">No editions yet. Compile one to get started.</p>
          </div>
        } @else {
          <div class="space-y-2 max-h-[180px] overflow-y-auto">
            @for (report of reports(); track report.id) {
              <div class="qt-card p-4 flex items-center justify-between hover:qt-bg-muted/50 transition-colors">
                <div class="flex-1 min-w-0">
                  <p class="qt-text-primary truncate">{{ report.filename }}</p>
                  <div class="flex gap-4 mt-1 qt-text-small">
                    <span>{{ dateOf(report.createdAt) }}</span>
                    <span>{{ sizeOf(report.size) }}</span>
                  </div>
                </div>
                <div class="ml-4 flex items-center gap-2">
                  <button
                    type="button"
                    class="qt-button qt-button-icon qt-button-secondary p-2"
                    title="View Report"
                    aria-label="View Report"
                    [disabled]="fetchingId() === report.id"
                    (click)="view(report)"
                  >
                    <qt-icon name="eye" class="w-4 h-4" />
                  </button>
                  <a
                    class="qt-button qt-button-icon qt-button-primary p-2"
                    title="Download Report"
                    aria-label="Download Report"
                    [href]="downloadOf(report.id)"
                    [download]="report.filename"
                  >
                    <qt-icon name="download" class="w-4 h-4" />
                  </a>
                  <button
                    type="button"
                    class="qt-button qt-button-icon qt-button-ghost hover:qt-text-destructive p-2"
                    title="Delete Report"
                    aria-label="Delete Report"
                    (click)="remove(report)"
                  >
                    <qt-icon name="trash" class="w-4 h-4" />
                  </button>
                </div>
              </div>
            }
          </div>
        }
      </div>

      @if (shown(); as report) {
        <qt-almanack-report-dialog [report]="report" (closed)="dismiss()" />
      }
    </div>
  `,
})
export class CapabilitiesReportCard {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  protected readonly run = inject(AlmanackRun);

  protected readonly title = ALMANACK_TITLE;
  protected readonly segments = SEGMENTS;
  protected readonly dateOf = (iso: string) => formatDateTime(iso);
  protected readonly sizeOf = (bytes: number) => formatBytes(bytes);
  protected readonly downloadOf = reportDownloadHref;

  /** The report being fetched to read. */
  protected readonly fetchingId = signal<string | null>(null);
  /** One opened from the list; it comes before one that has just been finished. */
  private readonly viewed = signal<ShownReport | null>(null);
  protected readonly shown = computed(() => this.viewed() ?? this.run.state().finished);

  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.system.capabilitiesReports,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<{ reports: ReportRow[] }>('/api/v1/system/tools?action=capabilities-report-list', { signal: abort }),
  }));
  protected readonly reports = computed(() => this.query.data()?.reports ?? []);

  private readonly deleter = injectMutation(() => ({
    mutationFn: (reportId: string) =>
      apiFetch('/api/v1/system/tools?action=capabilities-report-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportId }),
      }),
    onSuccess: () => {
      this.toasts.success('Report deleted');
    },
    onError: (error: Error) => {
      this.toasts.error(getErrorMessage(error));
    },
    onSettled: () => {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.system.capabilitiesReports });
    },
  }));

  protected async view(report: ReportRow): Promise<void> {
    this.fetchingId.set(report.id);
    try {
      const { content } = await apiFetch<{ content: string }>(
        `/api/v1/system/tools?action=capabilities-report-get&reportId=${report.id}`,
      );
      this.viewed.set({ id: report.id, filename: report.filename, content });
    } catch (error) {
      this.toasts.error(getErrorMessage(error));
    } finally {
      this.fetchingId.set(null);
    }
  }

  protected async remove(report: ReportRow): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: `Consign "${report.filename}" to the fire? The report is gone for good once it is.`,
      confirmLabel: 'Delete report',
      tone: 'danger',
    });
    if (confirmed) this.deleter.mutate(report.id);
  }

  protected dismiss(): void {
    if (this.viewed()) this.viewed.set(null);
    else this.run.dismissFinished();
  }
}
