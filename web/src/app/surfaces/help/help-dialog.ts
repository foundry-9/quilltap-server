import { ChangeDetectionStrategy, Component, effect, inject, linkedSignal, signal } from '@angular/core';

import { hasParamSegments } from '@/lib/help-guide/help-links';
import { getInitialTab, rememberTab, type HelpTab } from '@/lib/help-guide/help-tab';

import { FloatingDialog, FloatingDialogActions } from '../../ui/floating-dialog';
import { Icon } from '../../ui/icon';
import { injectWorkspaceNavigate } from '../../workspace/workspace-navigate';
import { HelpAskTab } from './ask-tab';
import { HelpEntityPicker } from './entity-picker';
import { HelpGuideTab } from './guide-tab';
import { HelpState } from './help-state';
import { HelpConversation } from './help-conversation';

/**
 * The Help dialog: the Guide, and Ask. The port of `HelpChatDialog`
 * (`components/help-chat/HelpChatDialog.tsx`). `HelpChat` draws it once and
 * keeps it; what is inside is drawn afresh each time Help opens.
 */
@Component({
  selector: 'qt-help-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FloatingDialog, FloatingDialogActions, HelpAskTab, HelpEntityPicker, HelpGuideTab, Icon],
  providers: [HelpConversation],
  host: { class: 'contents' },
  template: `
    <qt-floating-dialog
      title="Help"
      [open]="help.isOpen()"
      [minWidth]="480"
      [minHeight]="400"
      [initialGeometry]="{ width: 560 }"
      (closed)="help.close()"
    >
      <ng-container qtFloatingDialogActions>
        @if (tab() === 'ask' && help.currentChatId()) {
          <button
            type="button"
            title="New help chat"
            aria-label="New help chat"
            class="p-1 rounded qt-hover-accent qt-text-secondary transition-colors"
            (click)="conversation.goTo(null)"
          >
            <qt-icon name="plus" class="w-4 h-4" />
          </button>
        }
      </ng-container>

      @if (help.isOpen()) {
        @if (choosingFor(); as template) {
          <qt-help-entity-picker [urlTemplate]="template" (chosen)="chose($event)" (cancelled)="choosingFor.set(null)" />
        }

        <div class="flex-shrink-0 px-3 pt-2" role="tablist" aria-label="Help tabs">
          <div class="qt-tab-group">
            <button
              type="button"
              role="tab"
              id="help-tab-guide"
              aria-controls="help-panel-guide"
              class="qt-tab"
              [class.qt-tab-active]="tab() === 'guide'"
              [attr.aria-selected]="tab() === 'guide'"
              (click)="tab.set('guide')"
            >
              Guide
            </button>
            <button
              type="button"
              role="tab"
              id="help-tab-ask"
              aria-controls="help-panel-ask"
              class="qt-tab"
              [class.qt-tab-active]="tab() === 'ask'"
              [attr.aria-selected]="tab() === 'ask'"
              (click)="tab.set('ask')"
            >
              Ask
            </button>
          </div>
          <div class="qt-tab-divider"></div>
        </div>

        <!-- Both panels stay drawn, so changing tabs loses neither the page being read nor the question being typed. -->
        <div class="flex-1 min-h-0" role="tabpanel" id="help-panel-guide" aria-labelledby="help-tab-guide" [hidden]="tab() !== 'guide'">
          <qt-help-guide-tab />
        </div>
        <div class="flex-1 min-h-0" role="tabpanel" id="help-panel-ask" aria-labelledby="help-tab-ask" [hidden]="tab() !== 'ask'">
          <qt-help-ask-tab [active]="tab() === 'ask'" (navigated)="follow($event)" />
        </div>
      }
    </qt-floating-dialog>
  `,
})
export class HelpDialog {
  protected readonly help = inject(HelpState);
  protected readonly conversation = inject(HelpConversation);
  private readonly navigate = injectWorkspaceNavigate();

  /** The tab in front; a page asked for brings the Guide. */
  protected readonly tab = linkedSignal<ReturnType<HelpState['topicRequest']>, HelpTab>({
    source: this.help.topicRequest,
    computation: (request, previous) => (request ? 'guide' : (previous?.value ?? getInitialTab())),
  });
  /** An address that names a kind of page, while one is being chosen. */
  protected readonly choosingFor = signal<string | null>(null);

  constructor() {
    effect(() => rememberTab(this.tab()));
  }

  protected follow(url: string): void {
    if (hasParamSegments(url)) this.choosingFor.set(url);
    else this.navigate(url);
  }

  protected chose(url: string): void {
    this.choosingFor.set(null);
    this.navigate(url);
  }
}
