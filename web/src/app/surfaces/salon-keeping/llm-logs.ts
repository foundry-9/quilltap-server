import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { injectInfiniteQuery } from '@tanstack/angular-query';

import type { LLMLogListResponse } from '@/lib/api/contract/responses/llm-logs';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { LLMLog } from '@/lib/schemas/types';
import { nextLogOffset } from '@/lib/ui/salon/llm-inspector';

import { injectLoadFailure } from '../../ui/load-failure';
import { SalonSession } from '../salon/salon-session';

/**
 * The model calls made for one chat, and whether the Inspector that shows them
 * is open. The Salon's view provides it; the toolbar's toggle, each line's
 * button and the panel share it.
 */
@Injectable()
export class SalonLlmLogs {
  private readonly session = inject(SalonSession);

  /** Nothing is read for a chat with no lines. */
  private readonly query = injectInfiniteQuery(() => {
    const chatId = this.session.chatId();
    return {
      queryKey: queryKeys.llmLogs.byChat(chatId),
      queryFn: ({ pageParam, signal: abort }: { pageParam: number; signal: AbortSignal }) =>
        apiFetch<LLMLogListResponse>(
          `/api/v1/llm-logs?chatId=${chatId}&includeMessages=true${pageParam > 0 ? `&offset=${pageParam}` : ''}`,
          { signal: abort },
        ),
      initialPageParam: 0,
      getNextPageParam: (last: LLMLogListResponse) => nextLogOffset(last),
      enabled: chatId !== '' && this.session.messages().length > 0,
    };
  });

  /**
   * The calls of every page read, newest first, each once: a call logged between
   * two reads moves the others down by one, and the next page then begins with
   * a call the last one ended with.
   */
  readonly logs = computed(() => {
    const seen = new Set<string>();
    const all = this.query.data()?.pages.flatMap((page) => page.logs) ?? [];
    return all.filter((log) => !seen.has(log.id) && seen.add(log.id));
  });
  /** How many calls the chat has, read or not. */
  readonly total = computed(() => this.query.data()?.pages.at(-1)?.total ?? 0);
  readonly hasOlder = computed(() => this.query.hasNextPage());
  private readonly readingOlder = signal(false);
  /** An older page was asked for and is not in yet, also while it waits for a refresh. */
  readonly loadingOlder = this.readingOlder.asReadonly();
  readonly olderFailed = computed(() => this.query.isFetchNextPageError());
  /** Why there is no list at all, or null. An older page that failed is told of by its button. */
  readonly failure = injectLoadFailure(
    { data: () => this.query.data(), error: () => (this.olderFailed() ? null : this.query.error()) },
    'The list of logged calls',
    'The logged calls could not be read.',
  );
  readonly loading = computed(() => this.query.isLoading());
  readonly messagesWithLogs = computed(() => new Set(this.logs().flatMap((log) => (log.messageId ? [log.messageId] : []))));
  readonly loggingEnabled = computed(() => this.session.settings()?.llmLoggingSettings?.enabled !== false);

  readonly inspectorOpen = signal(false);
  /** The line whose calls the panel goes to and marks. */
  readonly inspectedMessageId = signal<string | null>(null);
  /** A refresh was asked for while an older page was being read. */
  private refreshAsked = false;

  constructor() {
    // A turn's calls are on record once it has ended.
    let responding = false;
    effect(() => {
      const now = this.session.streams.responding();
      if (responding && !now) untracked(() => this.refresh());
      responding = now;
    });
  }

  /** Read every page again that has been read; after an older page, when one is on its way. */
  refresh(): void {
    if (this.readingOlder()) {
      this.refreshAsked = true;
      return;
    }
    void this.query.refetch();
  }

  /**
   * Read the next page of older calls. A query has one request at a time, and
   * the later cancels the earlier, so this waits for a refresh under way.
   */
  async showOlder(): Promise<void> {
    if (!this.hasOlder() || this.readingOlder()) return;
    // The panel goes to the marked line whenever the list changes.
    this.inspectedMessageId.set(null);
    this.readingOlder.set(true);
    try {
      if (this.query.isFetching()) await this.query.refetch({ cancelRefetch: false });
      // The refresh may have found fewer.
      if (this.hasOlder()) await this.query.fetchNextPage();
    } finally {
      this.readingOlder.set(false);
      if (this.refreshAsked) {
        this.refreshAsked = false;
        this.refresh();
      }
    }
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
