import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { formatStartedAt } from '@/lib/ui/terminal/embed';
import type { TerminalSessionMeta } from '@/lib/ui/terminal/mode-api';

import { Icon } from '../../ui/icon';
import { Modal } from '../../ui/modal';

/**
 * Which running terminal to bring into Terminal Mode, or a new one. The port
 * of `TerminalSessionPicker` (`app/salon/[id]/components/TerminalSessionPicker.tsx`).
 * Shown only when the chat has terminals running; with none, one is started.
 */
@Component({
  selector: 'qt-terminal-session-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal],
  host: { class: 'contents' },
  template: `
    <qt-modal [open]="open()" title="Open Terminal Mode" maxWidth="md" [showCloseButton]="true" (closed)="closed.emit()">
      <div class="flex flex-col gap-3">
        <p class="text-sm qt-text-secondary">Pick a running terminal to bring into Terminal Mode, or fire up a fresh one.</p>
        <ul class="flex flex-col gap-2">
          @for (session of sessions(); track session.id) {
            <li>
              <button
                type="button"
                class="w-full text-left flex flex-col gap-0.5 px-3 py-2 rounded border qt-border-default hover:qt-bg-muted"
                (click)="attach.emit(session.id)"
              >
                <span class="text-sm font-medium truncate">{{ session.label || 'Terminal — ' + session.shell }}</span>
                <span class="text-xs qt-text-secondary truncate">{{ session.cwd }}</span>
                <span class="text-xs qt-text-secondary">Started {{ startedAt(session.startedAt) }}</span>
              </button>
            </li>
          }
          <li>
            <button
              type="button"
              class="w-full text-left flex items-center gap-2 px-3 py-2 rounded border qt-border-default hover:qt-bg-muted"
              (click)="spawnNew.emit()"
            >
              <qt-icon name="plus" class="w-4 h-4" />
              <span class="text-sm font-medium">New terminal</span>
            </button>
          </li>
        </ul>
      </div>
    </qt-modal>
  `,
})
export class TerminalSessionPicker {
  readonly open = input.required<boolean>();
  readonly sessions = input.required<readonly TerminalSessionMeta[]>();
  readonly attach = output<string>();
  readonly spawnNew = output<void>();
  readonly closed = output<void>();

  protected readonly startedAt = formatStartedAt;
}
