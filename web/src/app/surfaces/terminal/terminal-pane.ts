import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';

import { terminalPaneTitle } from '@/lib/ui/terminal/embed';
import type { TerminalMode as TerminalLayout } from '@/lib/ui/terminal/mode-api';

import { Icon } from '../../ui/icon';
import { Terminal } from './terminal';
import { injectTerminalSession } from './terminal-session';

/** How long the kill button waits for its second click. */
const CONFIRM_KILL_MS = 4_000;

/**
 * Terminal Mode's pane: a header with maximize, hide and kill over the live
 * terminal. The port of `TerminalPane` (`app/salon/[id]/components/TerminalPane.tsx`).
 * The Salon draws it into the chat's terminal tab. Kill asks for a second
 * click; hiding leaves the shell running.
 */
@Component({
  selector: 'qt-terminal-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Terminal],
  host: { class: 'qt-doc-pane-inner flex flex-col h-full overflow-hidden qt-bg-surface' },
  template: `
    <div class="qt-doc-header flex items-center justify-between gap-2 px-3 py-2 border-b qt-border-default">
      <div class="qt-doc-title min-w-0 truncate text-sm font-medium">{{ title() }}</div>
      <div class="flex items-center gap-1">
        <button type="button" class="qt-button-icon p-1" [title]="focusLabel()" [attr.aria-label]="focusLabel()" (click)="toggleFocusMode.emit()">
          <qt-icon [name]="mode() === 'focus' ? 'compress' : 'expand'" class="w-4 h-4" />
        </button>
        <button type="button" class="qt-button-icon p-1" title="Close pane (terminal stays alive)" aria-label="Close terminal pane" (click)="hidePane.emit()">
          <qt-icon name="minus" class="w-4 h-4" />
        </button>
        <button
          type="button"
          class="qt-button-icon p-1 qt-text-destructive"
          [class.opacity-70]="!confirming()"
          [class.hover:opacity-100]="!confirming()"
          [title]="killLabel()"
          [attr.aria-label]="killLabel()"
          (click)="onKill()"
        >
          <qt-icon name="close" class="w-4 h-4" />
        </button>
      </div>
    </div>
    <div class="flex-1 min-h-0 qt-terminal-surface">
      <qt-terminal [sessionId]="sessionId()" />
    </div>
  `,
})
export class TerminalPane {
  readonly sessionId = input.required<string>();
  readonly mode = input.required<TerminalLayout>();
  readonly toggleFocusMode = output<void>();
  /** Hide the pane and leave the shell running. */
  readonly hidePane = output<void>();
  /** End the shell and close the pane. */
  readonly kill = output<void>();

  private readonly session = injectTerminalSession(() => this.sessionId());
  protected readonly title = computed(() => terminalPaneTitle(this.session.meta()));
  protected readonly focusLabel = computed(() => (this.mode() === 'focus' ? 'Restore split layout' : 'Maximize terminal'));

  protected readonly confirming = signal(false);
  protected readonly killLabel = computed(() =>
    this.confirming() ? 'Click again to confirm: kill terminal and close pane' : 'Kill terminal and close pane',
  );
  private confirmTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // The question was about the session that was here when it was asked.
    effect(() => {
      this.sessionId();
      this.confirming.set(false);
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.confirmTimer));
  }

  protected onKill(): void {
    if (this.confirming()) {
      this.kill.emit();
      return;
    }
    this.confirming.set(true);
    clearTimeout(this.confirmTimer);
    this.confirmTimer = setTimeout(() => this.confirming.set(false), CONFIRM_KILL_MS);
  }
}
