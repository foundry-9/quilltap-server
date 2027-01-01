import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, linkedSignal, signal, viewChild } from '@angular/core';

import { LOG_FILTER_LABELS, filterLogs, type LogFilter } from '@/lib/ui/salon/llm-inspector';
import { salonOwnsKeyboard } from '@/lib/ui/salon/salon-keyboard';

import { ErrorAlert } from '../../ui/error-alert';
import { Icon } from '../../ui/icon';
import { SlideOverActions, SlideOverPanel } from '../../ui/slide-over-panel';
import { shortcut } from '../../workspace/shortcut';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { LlmInspectorEntry } from './inspector-entry';
import { SalonLlmLogs } from './llm-logs';

/** The panel slides in, and its rows are drawn, before the marked one is gone to. */
const SLIDE_IN_MS = 300;

/**
 * The LLM Inspector: every model call made for this chat, oldest first, in a
 * panel at the side.
 */
@Component({
  selector: 'qt-llm-inspector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, Icon, LlmInspectorEntry, SlideOverActions, SlideOverPanel],
  host: { class: 'contents' },
  template: `
    <qt-slide-over-panel [open]="llm.inspectorOpen()" title="LLM Inspector" ariaLabel="LLM Inspector Panel" (closed)="llm.closeInspector()">
      <ng-container qtSlideOverActions>
        <div class="flex items-center gap-2">
          <span class="text-xs qt-text-secondary">{{ shown().length }} {{ shown().length === 1 ? 'entry' : 'entries' }}</span>
          <select #choice class="qt-input text-xs py-1 px-2 h-auto" aria-label="Filter log entries" (change)="choose(choice.value)">
            @for (option of filters; track option.id) {
              <option [value]="option.id" [selected]="option.id === filter()">{{ option.label }}</option>
            }
          </select>
          <button
            type="button"
            class="qt-text-secondary hover:qt-text transition-colors p-1"
            aria-label="Refresh logs"
            title="Refresh logs"
            (click)="llm.refresh()"
          >
            <qt-icon name="refresh" class="w-4 h-4" />
          </button>
        </div>
      </ng-container>

      <div #list class="flex-1 overflow-y-auto px-3 py-3" tabindex="-1" role="group" aria-label="Logged calls">
        @if (drawn()) {
          @if (llm.loading()) {
            <div class="qt-loading-state py-12"><div class="animate-spin rounded-full h-6 w-6 border-b-2 qt-border-primary"></div></div>
          } @else if (!llm.loggingEnabled()) {
            <div class="text-center py-12 px-4">
              <qt-icon name="ban" class="w-10 h-10 mx-auto mb-3 qt-text-muted" />
              <p class="text-sm qt-text-secondary">LLM logging is disabled.</p>
              <p class="text-xs qt-text-muted mt-1">Enable it in Chat Settings to record API interactions.</p>
            </div>
          } @else if (llm.failure(); as reason) {
            <qt-error-alert [message]="reason" retryable (retried)="readAgain()" />
          } @else {
            @if (llm.hasOlder()) {
              <div class="flex items-center justify-between gap-2 pb-3">
                <p class="text-xs qt-text-secondary" role="status">{{ extent() }}</p>
                <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="llm.loadingOlder()" (click)="showOlder()">
                  {{ llm.loadingOlder() ? 'Loading older calls…' : llm.olderFailed() ? 'Try again' : 'Show older calls' }}
                </button>
              </div>
            }
            @if (shown().length === 0) {
              <div class="text-center py-12 px-4">
                <qt-icon name="file" class="w-10 h-10 mx-auto mb-3 qt-text-muted" />
                <p class="text-sm qt-text-secondary">No log entries yet.</p>
                <p class="text-xs qt-text-muted mt-1">Send a message to start recording LLM interactions.</p>
              </div>
            } @else {
              <div class="space-y-2">
                @for (log of shown(); track log.id) {
                  <qt-llm-inspector-entry [log]="log" [highlighted]="!!llm.inspectedMessageId() && log.messageId === llm.inspectedMessageId()" />
                }
              </div>
            }
          }
        }
      </div>
    </qt-slide-over-panel>
  `,
})
export class LlmInspector {
  protected readonly llm = inject(SalonLlmLogs);
  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');

  protected readonly filters = Object.entries(LOG_FILTER_LABELS).map(([id, label]) => ({ id: id as LogFilter, label }));
  protected readonly filter = signal<LogFilter>('all');
  protected readonly shown = computed(() => filterLogs([...this.llm.logs()].reverse(), this.filter()));

  /** How many calls are read, of how many; not how many the filter shows. */
  protected readonly extent = computed(() => `Showing the newest ${this.llm.logs().length.toLocaleString()} of ${this.llm.total().toLocaleString()}`);

  /** The rows are drawn from the first opening on, so an entry left open is open when the panel comes back. */
  protected readonly drawn = linkedSignal<boolean, boolean>({
    source: this.llm.inspectorOpen,
    computation: (open, previous) => open || (previous?.value ?? false),
  });

  constructor() {
    const workspace = inject(WorkspaceService);
    const tab = inject(WorkspaceTabRef);
    // Only the Salon in front answers, and only while calls are logged.
    shortcut('salon.toggle-inspector', () => this.llm.toggleInspector(), {
      enabled: () => salonOwnsKeyboard(workspace.state(), tab.id) && this.llm.loggingEnabled(),
    });

    effect((onCleanup) => {
      const messageId = this.llm.inspectedMessageId();
      if (!this.llm.inspectorOpen() || !messageId) return;
      const target = this.shown().find((log) => log.messageId === messageId);
      if (!target) return;
      const timer = setTimeout(
        () =>
          this.list()
            .nativeElement.querySelector(`[data-log-id="${CSS.escape(target.id)}"]`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
        SLIDE_IN_MS,
      );
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected showOlder(): void {
    this.keepFocus();
    void this.llm.showOlder();
  }

  protected readAgain(): void {
    this.keepFocus();
    this.llm.refresh();
  }

  /**
   * For a button that its own press disables or removes: the focus would fall
   * to the page, and Escape would no longer reach the panel.
   */
  private keepFocus(): void {
    this.list().nativeElement.focus({ preventScroll: true });
  }

  protected choose(filter: string): void {
    this.filter.set(filter as LogFilter);
  }
}
