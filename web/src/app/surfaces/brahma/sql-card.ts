import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { formatCell, type BrahmaSqlToolCallData } from '@/lib/ui/brahma-console/sql-tool-call';

import { Icon } from '../../ui/icon';
import { MessageBody } from '../salon/message-body';

const PANE_SUMMARY =
  'flex items-center gap-1 cursor-pointer select-none qt-text-secondary hover:qt-text text-xs font-medium list-none [&::-webkit-details-marker]:hidden';

/**
 * One `run_sql` call in a Console transcript: a line that says what was asked
 * of which database and how it went, opening on the query and on the rows it
 * brought back, or the reason it failed. It only shows; nothing here runs a
 * query. The port of `BrahmaToolCall` (`components/brahma-console/BrahmaToolCall.tsx`).
 */
@Component({
  selector: 'qt-console-sql-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, MessageBody],
  host: { class: 'block w-full' },
  template: `
    @let asked = call();
    <details class="qt-bg-muted border qt-border-default rounded-lg p-2.5 text-xs w-full">
      <summary class="qt-tool-card-summary" [attr.aria-label]="(asked.pending ? 'Running' : 'Ran') + ' SQL on ' + asked.database + ': ' + status().text">
        <qt-icon name="chevron-right" class="qt-tool-card-chevron w-3 h-3 qt-text-secondary" />
        <qt-icon name="database" class="w-3.5 h-3.5 qt-text-secondary" />
        <span class="font-semibold qt-text">{{ asked.pending ? 'Running SQL' : 'Ran SQL' }}</span>
        <span class="px-1.5 py-0.5 rounded qt-bg-default border qt-border-default font-mono qt-text-xs qt-text-secondary">{{ asked.database }}</span>
        <span class="qt-tool-card-preview font-mono qt-text-xs qt-text-secondary" aria-hidden="true">{{ preview() }}</span>
        <span class="ml-auto px-2 py-0.5 rounded qt-text-label-xs" [class]="status().tone">{{ status().text }}</span>
      </summary>
      <div class="mt-2">
        @if (asked.sql) {
          <details class="group" open>
            <summary [class]="PANE_SUMMARY">
              <qt-icon name="chevron-right" class="w-3 h-3 transition-transform group-open:rotate-90" />
              <span>Query</span>
            </summary>
            <div class="mt-1.5"><qt-message-body [content]="fenced()" /></div>
          </details>
        }
        <details class="group mt-2" open>
          <summary [class]="PANE_SUMMARY">
            <qt-icon name="chevron-right" class="w-3 h-3 transition-transform group-open:rotate-90" />
            <span>Result</span>
            @if (truncated()) {
              <span class="qt-text-xs qt-text-secondary font-normal ml-1">truncated</span>
            }
          </summary>
          <div class="mt-1.5">
            @if (asked.pending) {
              <div class="qt-text-secondary italic">Consulting the stacks…</div>
            } @else if (!asked.success) {
              <div class="qt-text-destructive whitespace-pre-wrap break-words font-mono">{{ asked.errorText || 'The query failed.' }}</div>
            } @else if (unreadable()) {
              <div class="qt-text-secondary whitespace-pre-wrap break-words font-mono">{{ asked.errorText }}</div>
            } @else if (rows().length === 0) {
              <div class="qt-text-secondary italic">No rows returned.</div>
            } @else {
              <!-- A region that scrolls must be reachable without a mouse. -->
              <div class="overflow-auto max-h-80 rounded border qt-border-default qt-bg-default" role="region" aria-label="Result" tabindex="0">
                <table class="w-full border-collapse text-xs">
                  <thead class="sticky top-0 qt-bg-muted">
                    <tr>
                      @for (column of columns(); track $index) {
                        <th class="text-left font-semibold px-2 py-1 border-b qt-border-default whitespace-nowrap">{{ column }}</th>
                      }
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of rows(); track $index) {
                      <tr class="border-b qt-border-default last:border-0">
                        @for (cell of row; track $index) {
                          <td class="px-2 py-1 align-top whitespace-pre-wrap break-words font-mono" [class]="cell.isNull ? 'qt-text-secondary italic' : 'qt-text'">{{ cell.text }}</td>
                        }
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
              <div class="mt-1 qt-text-xs qt-text-secondary">{{ counted() }}{{ truncated() ? ' · truncated at the row cap' : '' }}</div>
            }
          </div>
        </details>
      </div>
    </details>
  `,
})
export class ConsoleSqlCard {
  readonly call = input.required<BrahmaSqlToolCallData>();

  protected readonly PANE_SUMMARY = PANE_SUMMARY;
  protected readonly fenced = computed(() => '```sql\n' + this.call().sql + '\n```');
  /** The query on one line; the sheet cuts it to fit. */
  protected readonly preview = computed(() => (this.call().sql ?? '').replace(/\s+/g, ' ').trim());
  protected readonly columns = computed(() => this.call().envelope?.columns ?? []);
  protected readonly rows = computed(() => {
    const columns = this.columns();
    return (this.call().envelope?.rows ?? []).map((row) => columns.map((column) => formatCell(row[column])));
  });
  protected readonly truncated = computed(() => this.call().envelope?.truncated ?? false);
  /** It answered, but not with rows that can be read: its words are shown as they came. */
  protected readonly unreadable = computed(() => this.call().success && !this.call().envelope && !!this.call().errorText);
  protected readonly counted = computed(() => {
    const count = this.call().envelope?.rowCount ?? this.rows().length;
    return `${count} row${count === 1 ? '' : 's'}`;
  });
  protected readonly status = computed(() => {
    const { pending, success } = this.call();
    if (pending) return { text: 'Running…', tone: 'qt-text-secondary' };
    if (!success) return { text: 'Failed', tone: 'qt-badge-destructive' };
    if (this.unreadable()) return { text: 'Unreadable', tone: 'qt-text-secondary' };
    return { text: this.counted(), tone: 'qt-badge-success' };
  });
}
