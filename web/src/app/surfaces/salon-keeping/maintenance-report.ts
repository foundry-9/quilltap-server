import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { ConsolidationReport } from '@/lib/memory/consolidation.types';
import { PHASE_LABELS } from '@/lib/memory/maintenance/ledger-text';
import type { MaintenanceReport } from '@/lib/memory/maintenance/types';
import { CONSOLIDATION_SKIP_TEXT, REPORT_SKIP_TEXT, SKIP_TEXT, bucketLabel } from '@/lib/ui/memory/maintenance-run';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const plural = (count: number) => (count === 1 ? '' : 's');

/** A figure of a report, large, over what it counts. */
@Component({
  selector: 'qt-report-stat',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-card text-center">
      <p class="text-2xl font-bold">{{ value() }}</p>
      <p class="qt-text-xs qt-text-muted">{{ label() }}</p>
    </div>
  `,
})
export class ReportStat {
  readonly label = input.required<string>();
  readonly value = input.required<number | string>();
}

/** What consolidation folded, or would fold: its figures, and each cluster of notes with its digest. */
@Component({
  selector: 'qt-consolidation-report',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReportStat],
  host: { class: 'block space-y-3' },
  template: `
    @let one = report();
    @let stats = one.stats;
    @if (one.skippedReason; as reason) {
      <p class="qt-text-small qt-text-warning">{{ skipText[reason] }}</p>
    }
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <qt-report-stat label="Notes considered" [value]="stats.candidates" />
      <qt-report-stat label="Clusters worth folding" [value]="stats.clustersQualified" />
      <qt-report-stat label="Clusters attempted" [value]="stats.clustersAttempted" />
      <qt-report-stat label="Digests proposed" [value]="proposed()" />
    </div>
    <p class="qt-text-xs qt-text-muted">{{ remarks() }}</p>
    @if (one.clusters.length === 0 && !one.skippedReason) {
      <p class="qt-text-small qt-text-muted">Not a single cluster worth folding. The shelves are in good order.</p>
    }
    @for (cluster of one.clusters; track $index) {
      <div class="qt-card space-y-3">
        <div class="flex items-center justify-between gap-2">
          <p class="qt-text-label">Cluster {{ $index + 1 }} · {{ about(cluster) }} · {{ cluster.clusterKind }}</p>
          <span class="qt-text-xs qt-text-muted">{{ cluster.status }}</span>
        </div>
        @if (cluster.error) {
          <p class="qt-text-small qt-text-destructive">{{ cluster.error }}</p>
        }
        <div>
          <p class="qt-text-label-xs qt-text-muted mb-1">Notes to be folded ({{ cluster.memberIds.length }})</p>
          <ul class="space-y-1">
            @for (id of cluster.memberIds; track id) {
              @let alone = cluster.keepStandalone.includes(id);
              <li class="qt-text-small">
                <span [class.qt-text-warning]="alone">• {{ cluster.memberContents[$index] }}</span>
                @if (alone) {
                  <span class="qt-text-xs qt-text-muted">&ngsp;(kept on the shelf as it is)</span>
                }
              </li>
            }
          </ul>
        </div>
        @if (cluster.digests.length > 0) {
          <div>
            <p class="qt-text-label-xs qt-text-muted mb-1">{{ cluster.digests.length === 1 ? 'Proposed digest' : 'Proposed digests' }}</p>
            <ul class="space-y-2">
              @for (digest of cluster.digests; track digest.id) {
                <li class="border-l-2 qt-border-default pl-3">
                  <p class="qt-text-small">{{ digest.content }}</p>
                  <p class="qt-text-xs qt-text-muted">{{ digest.action === 'update' ? 'revises an existing digest' : 'new digest' }} · {{ digest.kind }} · importance {{ (digest.importance * 100).toFixed(0) }}% · from {{ digest.memberIds.length }} {{ digest.memberIds.length === 1 ? 'note' : 'notes' }}</p>
                </li>
              }
            </ul>
          </div>
        }
        @if (cluster.contradictions.length > 0) {
          <div>
            <p class="qt-text-label-xs qt-text-warning mb-1">Contradictions noticed ({{ cluster.contradictions.length }})</p>
            <ul class="space-y-1">
              @for (pair of cluster.contradictions; track $index) {
                <li class="qt-text-small">
                  • {{ pair.note || 'A newer note displaces an older one.' }}
                  <span class="qt-text-xs qt-text-muted">({{ short(pair.olderId) }} superseded by {{ short(pair.newerId) }})</span>
                </li>
              }
            </ul>
          </div>
        }
      </div>
    }
  `,
})
export class ConsolidationReportView {
  readonly report = input.required<ConsolidationReport>();

  protected readonly skipText = CONSOLIDATION_SKIP_TEXT;
  protected readonly about = bucketLabel;
  protected readonly proposed = computed(() => {
    const { stats, clusters } = this.report();
    return stats.digestsCreated + stats.digestsUpdated || clusters.reduce((count, cluster) => count + cluster.digests.length, 0);
  });
  protected readonly remarks = computed(() => {
    const { stats } = this.report();
    return [
      stats.clustersDeferred > 0 ? `${stats.clustersDeferred} further clusters wait for another run.` : '',
      stats.immatureSkipped > 0 ? `${stats.immatureSkipped} notes are too young to fold.` : '',
      stats.noEmbeddingSkipped > 0 ? `${stats.noEmbeddingSkipped} notes lack embeddings.` : '',
      stats.budgetExhausted ? 'The time budget ran out; the rest will keep.' : '',
      `${seconds(stats.durationMs)}.`,
    ]
      .filter(Boolean)
      .join(' ');
  });

  protected short(id: unknown): string {
    return String(id).slice(0, 8);
  }
}

/**
 * What a maintenance run would do for one character, phase by phase: the port
 * of `MaintenanceReportView` (`components/memory/maintenance-report.tsx`).
 */
@Component({
  selector: 'qt-maintenance-report',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsolidationReportView, ReportStat],
  host: { class: 'block' },
  template: `
    @let one = report();
    @if (one.skippedReason; as reason) {
      <p class="qt-text-small qt-text-warning">{{ skipText[reason] }}</p>
    } @else {
      <div class="space-y-5">
        <ul class="space-y-1">
          @for (phase of phases(); track phase.label) {
            <li class="qt-text-small flex items-baseline justify-between gap-3">
              <span [class.qt-text-muted]="!phase.ran">{{ phase.label }}</span>
              <span class="qt-text-xs qt-text-muted">{{ phase.outcome }}</span>
            </li>
          }
        </ul>

        @if (one.fold; as fold) {
          <section class="space-y-2">
            <h3 class="qt-text-label">{{ labels['fold-near-duplicates'] }}</h3>
            <div class="grid grid-cols-3 gap-3">
              <qt-report-stat label="Notes compared" [value]="fold.eligible" />
              <qt-report-stat label="Sets found" [value]="fold.groups.length" />
              <qt-report-stat [label]="one.dryRun ? 'Would fold' : 'Folded'" [value]="fold.folded" />
            </div>
            @if (foldRemarks(); as remarks) {
              <p class="qt-text-xs qt-text-muted">{{ remarks }}</p>
            }
          </section>
        }

        @if (one.consolidation; as consolidation) {
          <section class="space-y-2">
            <h3 class="qt-text-label">{{ labels.consolidate }}</h3>
            <qt-consolidation-report [report]="consolidation" />
          </section>
        }

        @if (one.demote; as demote) {
          <section class="space-y-2">
            <h3 class="qt-text-label">{{ labels.demote }}</h3>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <qt-report-stat label="Cap" [value]="demote.cap.toLocaleString()" />
              <qt-report-stat label="Counted" [value]="demote.demotable.toLocaleString()" />
              <qt-report-stat label="Exempt" [value]="demote.protected.toLocaleString()" />
              <qt-report-stat [label]="one.dryRun ? 'Would archive' : 'Archived'" [value]="demote.demoted.toLocaleString()" />
            </div>
            <p class="qt-text-xs qt-text-muted">
              {{
                demote.excess > 0
                  ? demote.excess.toLocaleString() + ' counted notes over the cap; the least protected go to the archive first.'
                  : 'Within the cap. Nothing need go to the archive.'
              }}
              Hand-written notes and digests are never counted and never moved.
            </p>
          </section>
        }

        @if (one.retire) {
          <section class="space-y-1">
            <h3 class="qt-text-label">{{ labels.retire }}</h3>
            <p class="qt-text-small">{{ retired() }}</p>
          </section>
        }

        @if (mirrored(); as line) {
          <section class="space-y-1">
            <h3 class="qt-text-label">{{ labels.mirror }}</h3>
            <p class="qt-text-small">{{ line }}</p>
          </section>
        }
      </div>
    }
  `,
})
export class MaintenanceReportView {
  readonly report = input.required<MaintenanceReport>();

  protected readonly labels = PHASE_LABELS;
  protected readonly skipText = REPORT_SKIP_TEXT;
  protected readonly phases = computed(() => {
    const { phases, dryRun } = this.report();
    return phases.map((outcome) => ({
      label: PHASE_LABELS[outcome.phase],
      ran: outcome.status === 'ran',
      outcome:
        outcome.status === 'ran'
          ? `${dryRun ? 'rehearsed' : 'ran'} · ${seconds(outcome.durationMs)}`
          : `skipped — ${SKIP_TEXT[outcome.skippedBecause ?? 'not-requested']}`,
    }));
  });
  protected readonly foldRemarks = computed(() => {
    const fold = this.report().fold;
    if (!fold) return '';
    return [
      fold.deferred > 0 ? `${fold.deferred} notes wait for a later comparison.` : '',
      fold.groupsDeferred > 0 ? `${fold.groupsDeferred} sets wait for the next run.` : '',
      fold.groupsFailed > 0 ? `${fold.groupsFailed} sets could not be folded and were left as they were.` : '',
    ]
      .filter(Boolean)
      .join(' ');
  });
  protected readonly retired = computed(() => {
    const { retire, dryRun } = this.report();
    if (!retire) return '';
    return retire.retired === 0
      ? `No superseded archive note is older than ${retire.retentionDays} days.`
      : `${retire.retired.toLocaleString()} superseded archive note${plural(retire.retired)} older than ${retire.retentionDays} days ${dryRun ? 'would be' : 'were'} let go.`;
  });
  protected readonly mirrored = computed(() => {
    const { mirror, dryRun } = this.report();
    const count = mirror?.subjects.length ?? 0;
    if (!mirror || count === 0) return '';
    const what = dryRun ? 'would be refreshed' : mirror.deferredToCommit ? 'refreshed once the run is committed' : 'refreshed';
    return `${count} subject file${plural(count)} ${what}.`;
  });
}

/** A rehearsal for everyone (the phases that call no model): a row for each character. */
@Component({
  selector: 'qt-maintenance-reports-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @if (rows().length === 0) {
      <p class="qt-text-small qt-text-muted">No character has any memories to tend.</p>
    } @else {
      <div class="max-h-80 overflow-y-auto border qt-border-default rounded-lg">
        <table class="w-full text-sm">
          <thead class="qt-bg-muted sticky top-0">
            <tr>
              <th class="text-left px-3 py-2 qt-text-secondary font-medium">Character</th>
              <th class="text-right px-3 py-2 qt-text-secondary font-medium">Would fold</th>
              <th class="text-right px-3 py-2 qt-text-secondary font-medium" title="Counted notes against the cap">Counted / cap</th>
              <th class="text-right px-3 py-2 qt-text-secondary font-medium">Would archive</th>
              <th class="text-right px-3 py-2 qt-text-secondary font-medium">Would let go</th>
            </tr>
          </thead>
          <tbody>
            @for (row of rows(); track row.characterId) {
              <tr>
                <td class="px-3 py-2 qt-text truncate max-w-[160px]">{{ row.characterName ?? 'Unnamed' }}</td>
                <td class="text-right px-3 py-2">{{ row.fold ? row.fold.folded : '—' }}</td>
                <td class="text-right px-3 py-2" [class.qt-text-destructive]="(row.demote?.excess ?? 0) > 0">
                  {{ row.demote ? row.demote.demotable.toLocaleString() + ' / ' + row.demote.cap.toLocaleString() : '—' }}
                </td>
                <td class="text-right px-3 py-2">{{ row.demote ? row.demote.demoted : '—' }}</td>
                <td class="text-right px-3 py-2">{{ row.retire ? row.retire.retired : '—' }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class MaintenanceReportsTable {
  readonly reports = input.required<readonly MaintenanceReport[]>();
  protected readonly rows = computed(() => this.reports().filter((report) => !report.skippedReason));
}
