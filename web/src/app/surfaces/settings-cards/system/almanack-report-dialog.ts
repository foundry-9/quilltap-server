import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { ALMANACK_TITLE } from '@/lib/tools/almanack/phases';

import { Icon } from '../../../ui/icon';
import { Modal, ModalFooter } from '../../../ui/modal';
import { PlainMarkdown } from '../shared/plain-markdown';
import { type ShownReport } from './almanack-run';

/** What each element of the report wears (the `components` of React's dialog). */
const DRESS: readonly (readonly [selector: string, classes: string])[] = [
  ['table', 'min-w-full border-collapse border qt-border-default'],
  ['thead', 'qt-bg-muted'],
  ['th', 'border qt-border-default px-3 py-2 text-left font-semibold'],
  ['td', 'border qt-border-default px-3 py-2'],
  ['h1', 'qt-heading-2 mt-6 mb-4 pb-2 border-b qt-border-default'],
  ['h2', 'qt-heading-3 mt-6 mb-3 pb-1 border-b qt-border-default'],
  ['h3', 'qt-heading-4 mt-4 mb-2'],
  ['h4', 'text-base font-semibold mt-3 mb-2'],
  ['ul', 'list-disc list-outside pl-6 my-2 space-y-1'],
  ['p', 'my-2 leading-relaxed'],
  ['strong', 'font-semibold'],
  ['em', 'italic qt-text-small'],
];

/** Where a report's file is fetched. */
export function reportDownloadHref(reportId: string): string {
  return `/api/v1/system/tools?action=capabilities-report-get&reportId=${reportId}&download=true`;
}

/**
 * One Almanack, open to read, with a Download. The port of
 * `CapabilitiesReportDialog` (`components/tools/capabilities-report-dialog.tsx`).
 */
@Component({
  selector: 'qt-almanack-report-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalFooter, PlainMarkdown],
  host: { class: 'block' },
  template: `
    <qt-modal
      maxWidth="6xl"
      dialogClass="w-full h-[90cqh]"
      bodyClass="qt-dialog-body-default flex-1 overflow-y-auto min-h-0"
      footerClass="qt-dialog-footer-default flex-shrink-0 flex justify-end gap-3"
      [title]="report().filename"
      [subtitle]="subtitle"
      [showCloseButton]="true"
      (closed)="closed.emit()"
    >
      <qt-plain-markdown
        class="prose prose-sm qt-prose-auto max-w-none"
        [content]="report().content"
        [gfm]="true"
        (rendered)="dress($event)"
      />
      <ng-container qtModalFooter>
        <a class="qt-button qt-button-secondary" [href]="downloadHref()" [download]="report().filename">
          <qt-icon name="download" class="w-4 h-4" />
          Download
        </a>
        <button type="button" class="qt-button qt-button-primary" (click)="closed.emit()">Close</button>
      </ng-container>
    </qt-modal>
  `,
})
export class AlmanackReportDialog {
  readonly report = input.required<ShownReport>();
  readonly closed = output<void>();

  protected readonly subtitle = ALMANACK_TITLE;
  protected readonly downloadHref = computed(() => reportDownloadHref(this.report().id));

  /** Put React's classes on what the Markdown made. */
  protected dress(root: HTMLElement): void {
    for (const table of [...root.querySelectorAll('table')]) {
      const frame = document.createElement('div');
      frame.className = 'overflow-x-auto my-4';
      table.replaceWith(frame);
      frame.append(table);
    }
    for (const [selector, classes] of DRESS) {
      for (const one of root.querySelectorAll(selector)) one.className = classes;
    }
    for (const code of root.querySelectorAll('code:not([class])')) {
      code.className = 'qt-bg-muted px-1.5 py-0.5 rounded text-sm font-mono';
    }
  }
}
