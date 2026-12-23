import { DestroyRef, computed, effect, inject, untracked, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../../data/realtime.service';

/** The fallback re-read, only while the realtime socket is down. */
const PASSIVE_POLL_MS = 30_000;
const WATCH_POLL_MS = 5_000;
const WATCH_TICKS = 36;

export interface StoryBackground {
  url: Signal<string | null>;
  fileId: Signal<string | null>;
  filename: Signal<string | null>;
  /** Watch for a backdrop that has been asked for: three minutes at most, polling only while the socket is down. */
  watch: () => void;
}

/**
 * A chat's story background: the port of `useStoryBackground`. `changed` runs
 * when the picture becomes another one, however the news arrived. Called in an
 * injection context.
 */
export function injectStoryBackground(chatId: string, enabled: () => boolean, changed: () => void): StoryBackground {
  const realtime = inject(RealtimeService);
  const query = injectQuery(() => ({
    queryKey: queryKeys.chats.background(chatId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ backgroundUrl?: string; fileId?: string | null; filename?: string | null }>(
        `/api/v1/chats/${chatId}?action=get-background`,
        { signal },
      ),
    refetchInterval: realtime.refetchInterval(enabled() ? PASSIVE_POLL_MS : false),
    refetchOnReconnect: false,
  }));
  const url = computed(() => query.data()?.backgroundUrl || null);

  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  inject(DestroyRef).onDestroy(stop);

  // The first answer is not a change; what comes after it may be.
  let known: string | null | undefined;
  effect(() => {
    if (!query.isSuccess()) return;
    const current = url();
    const before = known;
    known = current;
    if (before === undefined || before === current) return;
    untracked(changed);
    stop();
  });

  return {
    url,
    fileId: computed(() => query.data()?.fileId || null),
    filename: computed(() => query.data()?.filename || null),
    watch() {
      if (timer !== null) return;
      let ticks = 0;
      timer = setInterval(() => {
        ticks += 1;
        if (!realtime.connected()) void query.refetch();
        if (ticks >= WATCH_TICKS) stop();
      }, WATCH_POLL_MS);
    },
  };
}
