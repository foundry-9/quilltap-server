import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { ConsoleBody } from './console-body';
import { ConsoleEngines } from './console-engines';
import { ConsoleHeader } from './console-header';
import { ConsoleSeat } from './console-seat';

/**
 * The Brahma Console as a workspace tab. Its conversation is its own, apart
 * from the floating Console's. The port of `BrahmaConsoleView`
 * (`components/brahma-console/BrahmaConsoleView.tsx`).
 */
@Component({
  selector: 'qt-brahma-console-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsoleBody, ConsoleHeader],
  host: { class: 'contents' },
  template: `
    <div class="flex flex-col h-full min-h-0">
      @if (engines.isEligible()) {
        <div class="flex items-center justify-end gap-1 px-3 py-2 border-b qt-border-default/60"><qt-console-header [seat]="seat" /></div>
      }
      <qt-console-body [seat]="seat" />
    </div>
  `,
})
export class BrahmaConsoleView {
  protected readonly engines = inject(ConsoleEngines);
  protected readonly seat = new ConsoleSeat('quilltap:brahma-console-last-id');
}
