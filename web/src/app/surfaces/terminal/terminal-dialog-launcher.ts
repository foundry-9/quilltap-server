import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { terminalStateText } from '@/lib/ui/terminal/embed';

import { Modal, ModalHeaderActions } from '../../ui/modal';
import { Terminal } from './terminal';
import { TerminalEmbedActions, injectTerminalEmbedControls } from './terminal-embed-controls';

/**
 * An Ariel terminal announced on the Call Board: the port of
 * `TerminalDialogLauncher` (`app/salon/[id]/components/TerminalDialogLauncher.tsx`)
 * with the wide dialog it opens (`CallBoardDialog`). The column is too narrow
 * for a terminal, so the entry says how the session stands and has a button
 * that opens it in the dialog. The terminal is mounted only while the dialog
 * is open, and closing it leaves the session running. When the Salon's
 * Terminal Mode pane already shows the session, the button goes there instead.
 */
@Component({
  selector: 'qt-terminal-dialog-launcher',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalHeaderActions, Terminal, TerminalEmbedActions],
  host: { class: 'qt-call-board-terminal' },
  template: `
    <span class="qt-call-board-terminal-state">{{ stateText() }}</span>
    @if (controls.inTerminalPane()) {
      <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="controls.focusPane()">Go to the terminal pane</button>
    } @else {
      <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="open.set(true)">Open the terminal</button>
    }
    <!-- A terminal keeps Escape for the shell, so the dialog needs a visible way out. -->
    <qt-modal
      [open]="showing()"
      [title]="controls.title()"
      maxWidth="wide"
      dialogClass="qt-call-board-dialog"
      bodyClass="qt-dialog-body-default flex-1 overflow-y-auto qt-call-board-dialog-body"
      [showCloseButton]="true"
      [dirty]="false"
      (closed)="open.set(false)"
    >
      <ng-container qtModalHeaderActions>
        <qt-terminal-embed-actions [exited]="controls.exited()" (popOut)="controls.popOut()" (kill)="controls.kill()" />
      </ng-container>
      @if (showing()) {
        <div class="qt-terminal-surface qt-call-board-dialog-terminal">
          <qt-terminal [sessionId]="sessionId()" />
        </div>
      }
    </qt-modal>
  `,
})
export class TerminalDialogLauncher {
  readonly sessionId = input.required<string>();
  readonly chatId = input.required<string>();

  protected readonly controls = injectTerminalEmbedControls({ sessionId: this.sessionId, chatId: this.chatId });
  protected readonly open = signal(false);
  protected readonly showing = computed(() => this.open() && !this.controls.inTerminalPane());
  protected readonly stateText = computed(() => terminalStateText(this.controls.exited(), this.controls.session.state()));
}
