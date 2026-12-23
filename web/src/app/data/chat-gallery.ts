/**
 * `injectChatGallery(chatId)`: the one read of every picture in a
 * conversation (`GET /api/v1/chats/[id]?action=gallery`), for the gallery and
 * for the count beside the button that opens it. The port of `useChatGallery`
 * (`components/chat/hooks/useChatGallery.ts`).
 *
 * Realtime rides the `chats` topic; the interval is only the offline
 * fallback.
 */

import { computed, inject } from '@angular/core';
import { injectQuery, QueryClient } from '@tanstack/angular-query';

import type { ChatGalleryEntry, ChatGallerySource } from '@/lib/photos/chat-gallery.types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { readReactive, type Reactive } from './reactive';
import { RealtimeService } from './realtime.service';

export type { ChatGalleryEntry, ChatGallerySource } from '@/lib/photos/chat-gallery.types';

interface ChatGalleryResponse {
  entries: ChatGalleryEntry[];
  counts: Record<ChatGallerySource, number>;
  total: number;
}

const NO_ENTRIES: ChatGalleryEntry[] = [];
const NO_COUNTS: Record<ChatGallerySource, number> = {
  'story-background': 0,
  avatar: 0,
  portrait: 0,
  generated: 0,
  attachment: 0,
  kept: 0,
  inline: 0,
};

/** Cadence of the offline fallback poll, in ms. */
const FALLBACK_POLL_MS = 60_000;

export function injectChatGallery(chatId: Reactive<string | null | undefined>, options?: Reactive<{ enabled?: boolean } | undefined>) {
  const queryClient = inject(QueryClient);
  const realtime = inject(RealtimeService);
  const query = injectQuery(() => {
    const id = readReactive(chatId) ?? '';
    return {
      queryKey: queryKeys.chats.gallery(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<ChatGalleryResponse>(`/api/v1/chats/${id}?action=gallery`, { signal }),
      enabled: id !== '' && (readReactive(options)?.enabled ?? true),
      refetchInterval: realtime.refetchInterval(FALLBACK_POLL_MS),
    };
  });
  return {
    query,
    entries: computed(() => query.data()?.entries ?? NO_ENTRIES),
    counts: computed(() => query.data()?.counts ?? NO_COUNTS),
    total: computed(() => query.data()?.total ?? 0),
    /** Re-read after something this client did changed the chat's pictures. */
    invalidate: (): void => {
      const id = readReactive(chatId);
      if (id) void queryClient.invalidateQueries({ queryKey: queryKeys.chats.gallery(id) });
    },
  };
}
