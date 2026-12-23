import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { LLMLog } from '@/lib/schemas/types';

import { Modal } from '../../ui/modal';
import { LOG_TABS, LogDetails, type LogTab } from './log-details';

/**
 * Logged model calls in a dialog, one at a time: the port of
 * `LLMLogViewerModal` (`components/chat/LLMLogViewerModal.tsx`). A
 * character's page and the LLM Logs settings card open it. Mount it with
 * `@if`, or give it no logs and it draws nothing.
 */
@Component({
  selector: 'qt-llm-log-viewer-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LogDetails, Modal],
  host: { class: 'contents' },
  template: `
    @if (log(); as call) {
      <!-- The one control chooses which call to look at: nothing to guard. -->
      <qt-modal title="LLM Request/Response Log" maxWidth="3xl" [showCloseButton]="true" [dirty]="false" (closed)="closed.emit()">
        <div class="flex flex-col h-full">
          @if (logs().length > 1) {
            <div class="px-4 py-3 border-b qt-border mb-4">
              <label for="log-select" class="block text-sm qt-text-secondary mb-2">Select Log</label>
              <select #choice id="log-select" class="w-full qt-input" (change)="chosen.set(choice.selectedIndex)">
                @for (one of logs(); track one.id) {
                  <option [selected]="$index === index()">{{ nameOf(one) }}</option>
                }
              </select>
            </div>
          }
          <div class="px-4 py-2 border-b qt-border text-xs qt-text-secondary">{{ when() }}</div>
          <div class="flex border-b qt-border">
            @for (face of tabs; track face.id) {
              <button
                type="button"
                class="px-4 py-3 qt-label transition-colors border-b-2"
                [class]="tab() === face.id ? 'qt-border-primary qt-text' : 'border-transparent qt-text-secondary hover:qt-text'"
                (click)="tab.set(face.id)"
              >{{ face.label }}</button>
            }
          </div>
          <div class="flex-1 overflow-y-auto px-4 py-4 text-sm"><qt-log-details [log]="call" [tab]="tab()" /></div>
        </div>
      </qt-modal>
    }
  `,
})
export class LlmLogViewerModal {
  readonly logs = input.required<readonly LLMLog[]>();
  readonly closed = output<void>();

  protected readonly tabs = LOG_TABS;
  protected readonly tab = signal<LogTab>('request');
  protected readonly chosen = signal(0);
  protected readonly index = computed(() => Math.min(this.chosen(), Math.max(0, this.logs().length - 1)));
  protected readonly log = computed<LLMLog | undefined>(() => this.logs()[this.index()]);
  protected readonly when = computed(() => {
    const log = this.log();
    return log ? new Date(log.createdAt).toLocaleString() : '';
  });

  protected nameOf(log: LLMLog): string {
    return `${new Date(log.createdAt).toLocaleTimeString()} - ${log.type} (${log.provider}/${log.modelName})`;
  }
}
