import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { ImportResultUI } from '@/lib/ui/import-export/types';

import { WizardOutcome } from './wizard-outcome';

/** The kinds that count for something, named in words (`imageProfiles` reads "image Profiles", capitalised by the style). */
function tally(counts: Record<string, number> | undefined): Array<{ kind: string; name: string; value: number }> {
  return Object.entries(counts ?? {})
    .filter(([, value]) => value !== 0)
    .map(([kind, value]) => ({ kind, name: kind.replace(/([A-Z])/g, ' $1').trim(), value }));
}

/**
 * What an import brought in, what it left, and what it warns of: the port of
 * `ImportCompleteStep`. An import the server refused, or that stopped partway
 * (`success: false`), is told as the failure it is: why first, then what had
 * already been written, which the server does not take back. The counts are of
 * the kinds it had finished, so the kind it stopped in may have added more.
 */
@Component({
  selector: 'qt-import-complete-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WizardOutcome],
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      @if (failed()) {
        <qt-data-wizard-outcome title="Import Failed" [failed]="true" [error]="reason()" />
      } @else {
        <qt-data-wizard-outcome title="Import Complete" />
      }

      @if (!failed() || imported().length > 0 || skipped().length > 0) {
        <div class="p-4 qt-bg-muted/50 rounded-lg space-y-2">
          @if (failed() && imported().length > 0) {
            <p class="qt-text-small">At least these had been brought in before the mishap, and they remain:</p>
          }
          @for (row of imported(); track row.kind) {
            <div class="flex justify-between">
              <span class="qt-text capitalize">{{ row.name }}</span>
              <span class="font-medium qt-text-success">+{{ row.value }}</span>
            </div>
          }
          @for (row of skipped(); track row.kind) {
            <div class="flex justify-between">
              <span class="qt-text capitalize">{{ row.name }} (skipped)</span>
              <span class="font-medium qt-text-secondary">{{ row.value }}</span>
            </div>
          }
        </div>
      }

      @if (warnings().length > 0) {
        <div class="p-4 qt-bg-warning/10 border qt-border-warning/30 rounded-lg">
          <h4 class="font-medium qt-text-warning mb-2">Warnings</h4>
          <ul class="space-y-1">
            @for (warning of warnings(); track $index) {
              <li class="text-sm qt-text-warning">• {{ warning }}</li>
            }
          </ul>
        </div>
      }
    </div>
  `,
})
export class ImportCompleteStep {
  readonly result = input.required<ImportResultUI>();
  protected readonly failed = computed(() => this.result().success === false);
  /** The server puts why it failed last among the warnings. */
  protected readonly reason = computed(() => this.result().warnings?.at(-1) ?? 'Failed to import data');
  protected readonly warnings = computed(() => {
    const said = this.result().warnings ?? [];
    return this.failed() ? said.slice(0, -1) : said;
  });
  protected readonly imported = computed(() => tally(this.result().imported));
  protected readonly skipped = computed(() => tally(this.result().skipped));
}
