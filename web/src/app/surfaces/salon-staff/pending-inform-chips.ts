import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../../data/realtime.service';
import { cancelInform, readInforms } from '../../data/salon-staff';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { Tooltip } from '../../ui/tooltip';
import { SalonSession } from '../salon/salon-session';

/** The re-read while the realtime socket is down. */
const FALLBACK_POLL_MS = 60_000;

/** The first line of the passage that says anything. */
const firstLine = (markdown: string): string => (markdown.split('\n').find((line) => line.trim()) ?? '').trim();

/**
 * The notes still waiting on somebody's turn, over the composer: a chip each,
 * with whom it is for, the passage's first line, and a way to withdraw it. The
 * port of `PendingInformChips`. The `chats` realtime topic keeps it fresh.
 */
@Component({
  selector: 'qt-pending-inform-chips',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip],
  host: { class: 'contents' },
  template: `
    @if (batches().length > 0) {
      <div class="qt-chat-attachment-list mb-2">
        @for (chip of chips(); track chip.batchId) {
          <div class="qt-chat-tool-result-chip">
            <qt-tooltip class="gap-2 min-w-0" [content]="chip.tip">
              <qt-icon name="info" class="qt-chat-attachment-chip-icon qt-chat-attachment-chip-icon-info" />
              <span class="qt-text max-w-[280px] truncate">{{ chip.label }}</span>
            </qt-tooltip>
            <qt-tooltip [content]="chip.permanent ? 'Withdraw this standing inform' : 'Withdraw this inform'">
              <button
                type="button"
                class="qt-chat-attachment-chip-remove"
                [attr.aria-label]="'Withdraw the inform for ' + chip.names"
                [disabled]="cancel.isPending()"
                (click)="cancel.mutate(chip.batchId)"
              >
                <qt-icon name="close" class="w-4 h-4" />
              </button>
            </qt-tooltip>
          </div>
        }
      </div>
    }
  `,
})
export class PendingInformChips {
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly realtime = inject(RealtimeService);
  private readonly chatId = this.session.chatId;

  private readonly query = injectQuery(() => ({
    queryKey: queryKeys.chats.informs(this.chatId()),
    queryFn: ({ signal }: { signal: AbortSignal }) => readInforms(this.chatId(), signal),
    enabled: !!this.chatId(),
    refetchInterval: this.realtime.refetchInterval(FALLBACK_POLL_MS),
  }));
  protected readonly batches = computed(() => this.query.data()?.batches ?? []);
  protected readonly chips = computed(() =>
    this.batches().flatMap(({ batchId, permanent, contentMarkdown, pendingParticipantIds }) => {
      const names = pendingParticipantIds.map((id) => this.session.participantNames()[id]).filter(Boolean).join(', ');
      // Every seat it was for has left the chat.
      if (!names) return [];
      const line = firstLine(contentMarkdown);
      return [
        {
          batchId,
          permanent,
          names,
          label: permanent ? `Informing ${names} on every turn in this chat` : `Informing ${names} before their next turn`,
          tip: permanent ? `Standing in this chat until withdrawn — ${line}` : line,
        },
      ];
    }),
  );

  protected readonly cancel = injectMutation(() => ({
    mutationFn: (batchId: string) => cancelInform(this.chatId(), batchId),
    onSuccess: () => void this.toasts.success('The note has been withdrawn'),
    onError: (error: unknown) => void this.toasts.error(apiErrorMessage(error, 'Failed to withdraw the inform')),
    onSettled: () => void this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.informs(this.chatId()) }),
  }));
}
