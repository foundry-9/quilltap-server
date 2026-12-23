import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { ConsoleModelPicker } from '../../ui/console-model-picker';
import { Icon } from '../../ui/icon';
import { ConsoleEngines } from './console-engines';
import type { ConsoleSeat } from './console-seat';

/**
 * What a Console's title bar holds: the Writing Assistant's switch (a badge
 * once a conversation is open, for its mode is settled then), the engine, and
 * the ways back to past conversations and to a new one. The `headerActions` of
 * `BrahmaConsolePanel` (`components/brahma-console/BrahmaConsolePanel.tsx`).
 */
@Component({
  selector: 'qt-console-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsoleModelPicker, Icon],
  host: { class: 'contents' },
  template: `
    @if (engines.isEligible()) {
      <div class="flex items-center gap-1">
        @if (!seat().chatId()) {
          <button
            type="button"
            role="switch"
            class="qt-console-writing-switch"
            title="Writing Assistant: every answer is a finished piece, ready to copy, download or file"
            [class.qt-console-writing-switch-on]="seat().pendingWriting()"
            [attr.aria-checked]="seat().pendingWriting()"
            (click)="seat().pendingWriting.set(!seat().pendingWriting())"
          >
            <qt-icon name="pencil" class="w-3.5 h-3.5" />
            <span class="qt-console-writing-switch-label">Writing Assistant</span>
            <span class="qt-console-writing-switch-track" aria-hidden="true"><span></span></span>
          </button>
        } @else if (seat().writing()) {
          <span class="qt-console-writing-badge" title="The mode is settled when a conversation opens; this one is a writing desk for good.">
            <qt-icon name="pencil" class="w-3.5 h-3.5" />
            <span class="qt-console-writing-switch-label">Writing Assistant</span>
          </span>
        }
        <qt-console-model-picker [profiles]="engines.all()" [activeId]="seat().engineId()" (selected)="seat().chooseEngine($event)" />
        @if (seat().chatId()) {
          <button
            type="button"
            title="Past conversations"
            aria-label="Past conversations"
            class="p-1 rounded qt-hover-accent qt-text-secondary transition-colors"
            (click)="seat().showLauncher()"
          >
            <qt-icon name="clock" class="w-4 h-4" />
          </button>
          <button
            type="button"
            title="New conversation"
            aria-label="New conversation"
            class="p-1 rounded qt-hover-accent qt-text-secondary transition-colors"
            (click)="seat().showLauncher()"
          >
            <qt-icon name="plus" class="w-4 h-4" />
          </button>
        }
      </div>
    }
  `,
})
export class ConsoleHeader {
  readonly seat = input.required<ConsoleSeat>();
  protected readonly engines = inject(ConsoleEngines);
}
