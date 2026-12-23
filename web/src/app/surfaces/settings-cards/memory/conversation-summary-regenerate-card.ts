import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { writeErrorText } from '@/lib/query/error-text';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { ToastService } from '../../../ui/toast.service';
import { injectJobFanOutStatus } from './job-fan-out-status';
import { QueryClient, injectMutation } from '@tanstack/angular-query';

const STATUS_URL = '/api/v1/system/conversation-summaries?action=regenerate';
/** The poll's pace, used only while the realtime socket is down. */
const POLL_INTERVAL_MS = 5000;

/**
 * The Conversation Summaries card: write every summarised chat into its
 * participants' vaults again, in the background. The port of
 * `ConversationSummaryRegenerateCard`.
 */
@Component({
  selector: 'qt-conversation-summary-regenerate-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  host: { class: 'block' },
  template: `
    <div class="space-y-4">
      <p class="qt-text-small qt-text-muted">
        Re-mirrors every summarised conversation into each participant&rsquo;s vault under <code>Conversation Summaries/</code>, where the Commonplace Book draws the &ldquo;relevant past conversations&rdquo; it offers a character before their turn. Run this to seed those files for older chats, or to repair them after a format change. Nothing is deleted that isn&rsquo;t replaced; the work runs in the background, so you may close this tab and come back whenever.
      </p>

      @if (inFlight() > 0) {
        <p class="qt-text-small qt-text-muted">
          In flight: {{ inFlight() }} regeneration{{ inFlight() === 1 ? '' : 's' }}.
        </p>
      }

      <div class="flex items-center gap-3">
        <button type="button" class="qt-button qt-button-primary" [disabled]="regenerate.isPending()" (click)="start()">
          {{ regenerate.isPending() ? 'Enqueuing…' : 'Regenerate conversation summaries' }}
        </button>
        <span class="qt-text-small qt-text-muted">Re-mirrors every summarised chat across all characters.</span>
      </div>

      @if (error(); as message) {
        <p class="qt-text-small qt-text-destructive">{{ message }}</p>
      }
    </div>
  `,
})
export class ConversationSummaryRegenerateCard {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  private readonly status = injectJobFanOutStatus<{ inFlight?: number }>({
    queryKey: queryKeys.system.conversationSummaryRegenerate,
    url: STATUS_URL,
    pollMs: POLL_INTERVAL_MS,
    inFlightOf: (status) => status.inFlight ?? 0,
  });
  protected readonly inFlight = computed(() => this.status.data()?.inFlight ?? 0);
  protected readonly error = signal<string | null>(null);

  protected readonly regenerate = injectMutation(() => ({
    mutationFn: () =>
      apiFetch<{ message?: string }>(STATUS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
    onSuccess: async (answer: { message?: string }) => {
      this.toasts.success(answer.message || 'Conversation summaries are being re-mirrored in the background');
      notifyQueueChange();
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.system.conversationSummaryRegenerate });
    },
    onError: (failure: Error) => {
      const message = writeErrorText(failure, 'Failed to start regeneration');
      this.error.set(message);
      this.toasts.error(message);
    },
  }));

  protected start(): void {
    this.error.set(null);
    this.regenerate.mutate();
  }
}
