import { computed, inject, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { AtlasMention } from '@/lib/schemas/atlas.types';
import type { AbsentMentionChip, MentionChipData } from '@/lib/ui/salon/mention-chips';

import { RealtimeService } from '../../data/realtime.service';

/** The fallback re-read, only while the realtime socket is down. */
const FALLBACK_POLL_MS = 60_000;

export type AbsentMention = AbsentMentionChip & { messageId: string; avatarUrl?: string | null };

export interface ChatMentions {
  /** Characters named who are not in the room, each at its first mention. */
  absent: Signal<AbsentMention[]>;
  /** Atlas things named, each at its first mention. */
  atlas: Signal<AtlasMention[]>;
  /** Message id to the chips it carries: people first, so a person's chip wins a run the two share. */
  byMessage: Signal<ReadonlyMap<string, MentionChipData[]>>;
}

/** A chat's name chips: the port of `useChatMentions`, one read of each kind for the whole chat. Called in an injection context. */
export function injectChatMentions(chatId: () => string): ChatMentions {
  const realtime = inject(RealtimeService);
  const read = <Row>(key: (id: string) => readonly unknown[], action: 'absent-mentions' | 'atlas-mentions') =>
    injectQuery(() => ({
      queryKey: key(chatId()),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ mentions: Row[] }>(`/api/v1/chats/${chatId()}?action=${action}`, { signal }),
      enabled: !!chatId(),
      refetchInterval: realtime.refetchInterval(FALLBACK_POLL_MS),
      staleTime: 30_000,
    }));
  const absentQuery = read<AbsentMention>(queryKeys.chats.absentMentions, 'absent-mentions');
  const atlasQuery = read<AtlasMention>(queryKeys.chats.atlasMentions, 'atlas-mentions');
  const absent = computed(() => absentQuery.data()?.mentions ?? []);
  const atlas = computed(() => atlasQuery.data()?.mentions ?? []);
  return {
    absent,
    atlas,
    byMessage: computed(() => {
      const chips = new Map<string, MentionChipData[]>();
      const add = (messageId: string, chip: MentionChipData) =>
        chips.set(messageId, [...(chips.get(messageId) ?? []), chip]);
      for (const mention of absent()) add(mention.messageId, mention);
      for (const { messageId, entryId, text, card } of atlas()) add(messageId, { kind: 'thing', entryId, text, card });
      return chips;
    }),
  };
}
