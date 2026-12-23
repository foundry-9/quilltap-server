import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { LLMLogListResponse } from '@/lib/api/contract/responses/llm-logs';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { LLMLog } from '@/lib/schemas/types';

import { SalonSession } from '../salon/salon-session';

const NO_LOGS: LLMLog[] = [];

/**
 * The model calls made for one chat, and whether the Inspector that shows them
 * is open: the port of `useLLMLogs` (`app/salon/[id]/hooks/useLLMLogs.ts`).
 * The Salon's view provides it; the toolbar's toggle, each line's button and
 * the panel share it.
 */
@Injectable()
export class SalonLlmLogs {
  private readonly session = inject(SalonSession);

  /** Nothing is read for a chat with no lines. */
  private readonly query = injectQuery(() => {
    const chatId = this.session.chatId();
    return {
      queryKey: queryKeys.llmLogs.byChat(chatId),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
        apiFetch<LLMLogListResponse>(`/api/v1/llm-logs?chatId=${chatId}&includeMessages=true`, { signal: abort }),
      enabled: chatId !== '' && this.session.messages().length > 0,
    };
  });

  /** Newest first, as the server sends them. */
  readonly logs = computed(() => this.query.data()?.logs ?? NO_LOGS);
  readonly loading = computed(() => this.query.isLoading());
  readonly messagesWithLogs = computed(() => new Set(this.logs().flatMap((log) => (log.messageId ? [log.messageId] : []))));
  readonly loggingEnabled = computed(() => this.session.settings()?.llmLoggingSettings?.enabled !== false);

  readonly inspectorOpen = signal(false);
  /** The line whose calls the panel goes to and marks. */
  readonly inspectedMessageId = signal<string | null>(null);

  constructor() {
    // A turn's calls are on record once it has ended.
    let responding = false;
    effect(() => {
      const now = this.session.streams.responding();
      if (responding && !now) untracked(() => this.refresh());
      responding = now;
    });
  }

  refresh(): void {
    void this.query.refetch();
  }

  /** Open the panel at one line's calls. */
  inspect(messageId: string): void {
    this.inspectedMessageId.set(messageId);
    this.inspectorOpen.set(true);
  }

  toggleInspector(): void {
    if (this.inspectorOpen()) {
      this.inspectorOpen.set(false);
      return;
    }
    this.inspectedMessageId.set(null);
    this.inspectorOpen.set(true);
  }

  closeInspector(): void {
    this.inspectorOpen.set(false);
    this.inspectedMessageId.set(null);
  }
}
