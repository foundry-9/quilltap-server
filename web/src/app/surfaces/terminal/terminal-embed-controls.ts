import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, untracked, type Signal } from '@angular/core';

import { announceTerminalExited, focusTerminalPane, terminalEmbedTitle } from '@/lib/ui/terminal/embed';
import { killTerminalSessionApi } from '@/lib/ui/terminal/mode-api';

import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { injectWorkspaceTabId } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { TerminalMode } from './terminal-mode';
import { injectTerminalSession, type TerminalSession } from './terminal-session';

/** The announcement a terminal is shown from. */
export interface TerminalAnnouncement {
  sessionId: () => string;
  chatId: () => string;
  label?: () => string | null | undefined;
}

export interface TerminalEmbedControls {
  readonly session: TerminalSession;
  /** Whether the shell has ended. */
  readonly exited: Signal<boolean>;
  /** Whether the Salon's Terminal Mode pane already shows the session. */
  readonly inTerminalPane: Signal<boolean>;
  readonly title: Signal<string>;
  kill(): Promise<void>;
  popOut(): void;
  focusPane(): void;
}

/**
 * What a terminal shown from a Salon announcement needs, whether it is drawn
 * inline in the chat (`TerminalEmbed`) or opened from the Call Board in a
 * dialog (`TerminalDialogLauncher`). The port of `useTerminalEmbedControls`
 * (`components/terminal/useTerminalEmbedControls.tsx`). It also tells the
 * Salon when the shell ends, so that Ariel's closing announcement appears.
 *
 * Call it in an injection context.
 */
export function injectTerminalEmbedControls({ sessionId, chatId, label }: TerminalAnnouncement): TerminalEmbedControls {
  const toast = inject(ToastService);
  const workspace = inject(WorkspaceService);
  // The Salon's tab, which a terminal popped out of it belongs to.
  const salonTabId = injectWorkspaceTabId();
  const mode = inject(TerminalMode, { optional: true });
  const session = injectTerminalSession(sessionId);

  // The server closes the socket right after the exit, and the close reads as
  // an error: the exit record decides.
  const exited = computed(() => session.state() === 'exited' || session.exitInfo() !== null);
  let announced = false;
  effect(() => {
    if (!exited() || announced) return;
    announced = true;
    untracked(() => announceTerminalExited(chatId(), sessionId()));
  });

  return {
    session,
    exited,
    inTerminalPane: computed(() => mode?.shows(sessionId()) ?? false),
    title: computed(() => terminalEmbedTitle(session.meta(), label?.())),
    kill: async () => {
      try {
        await killTerminalSessionApi(sessionId());
      } catch (error) {
        toast.error('Failed to terminate session');
        console.error('Kill session error:', error);
      }
    },
    popOut: () => {
      workspace.openTab('terminal', { chatId: chatId(), sessionId: sessionId() }, salonTabId ? { parentTabId: salonTabId } : undefined);
    },
    focusPane: focusTerminalPane,
  };
}

/** The pop-out and kill buttons shown beside a terminal's title. The port of `TerminalEmbedActions`. */
@Component({
  selector: 'qt-terminal-embed-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'flex items-center gap-2' },
  template: `
    <button type="button" class="qt-button-icon text-sm" title="Pop out" aria-label="Pop out the terminal" (click)="popOut.emit()">
      <qt-icon name="external-link" class="w-4 h-4" />
    </button>
    @if (!exited()) {
      <button
        type="button"
        class="qt-button-icon text-sm qt-text-destructive opacity-70 hover:opacity-100"
        title="Kill session"
        aria-label="Kill the terminal session"
        (click)="kill.emit()"
      >
        <qt-icon name="close" class="w-4 h-4" />
      </button>
    }
  `,
})
export class TerminalEmbedActions {
  readonly exited = input.required<boolean>();
  readonly popOut = output<void>();
  readonly kill = output<void>();
}
