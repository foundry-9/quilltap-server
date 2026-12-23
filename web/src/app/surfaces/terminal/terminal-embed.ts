import { ChangeDetectionStrategy, Component, Injector, OnInit, inject, input, runInInjectionContext, type WritableSignal } from '@angular/core';

import { Icon } from '../../ui/icon';
import { booleanCodec, persistentState } from '../../ui/persistent-state';
import { Terminal } from './terminal';
import { TerminalEmbedActions, injectTerminalEmbedControls } from './terminal-embed-controls';

/**
 * A terminal drawn inside an Ariel announcement in the chat: a header with
 * pop-out and kill over the live terminal, which folds away. The port of
 * `TerminalEmbed` (`components/terminal/TerminalEmbed.tsx`). Whether it is
 * folded is remembered in this browser, by session.
 */
@Component({
  selector: 'qt-terminal-embed',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Terminal, TerminalEmbedActions],
  host: { class: 'block qt-terminal-embed' },
  template: `
    <div class="qt-terminal-embed-header">
      <div class="flex items-center gap-2 flex-1">
        <button type="button" class="qt-button-icon p-1" [attr.aria-label]="collapsed() ? 'Expand' : 'Collapse'" (click)="toggleCollapse()">
          <qt-icon name="arrow-down" class="w-4 h-4 transition-transform" [class.-rotate-90]="collapsed()" />
        </button>
        <h3 class="text-sm font-medium">{{ controls.title() }}</h3>
      </div>
      <qt-terminal-embed-actions [exited]="controls.exited()" (popOut)="controls.popOut()" (kill)="controls.kill()" />
    </div>

    @if (!collapsed()) {
      @if (controls.inTerminalPane()) {
        <div class="qt-terminal-embed-footer">
          <span class="qt-text-secondary">Showing in Terminal Mode pane.</span>
          <button type="button" class="qt-button-secondary text-xs px-2 py-1" title="Focus the Terminal Mode pane" (click)="controls.focusPane()">Go to pane →</button>
        </div>
      } @else {
        <div class="qt-terminal-surface" style="height: 360px">
          <qt-terminal [sessionId]="sessionId()" />
        </div>
      }
    }
  `,
})
export class TerminalEmbed implements OnInit {
  readonly sessionId = input.required<string>();
  readonly chatId = input.required<string>();
  readonly label = input<string | null>();

  protected readonly controls = injectTerminalEmbedControls({ sessionId: this.sessionId, chatId: this.chatId, label: this.label });

  private readonly injector = inject(Injector);
  protected collapsed!: WritableSignal<boolean>;

  ngOnInit(): void {
    // The key is the session's, which is known once the inputs are.
    this.collapsed = runInInjectionContext(this.injector, () =>
      persistentState(`terminalEmbed:${this.sessionId()}:collapsed`, false, booleanCodec),
    );
  }

  protected toggleCollapse(): void {
    this.collapsed.update((collapsed) => !collapsed);
  }
}
