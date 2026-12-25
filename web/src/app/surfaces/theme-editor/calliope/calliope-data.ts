/**
 * Calliope's conversations about a draft, as the app reads them. Over the
 * requests in `lib/ui/theme-editor/calliope-client.ts`. Every function is
 * called in an injection context, and its arguments are functions that read
 * signals.
 */

import { inject } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import { fetchCalliopeChats, fetchCalliopeMessages, fetchCalliopePictureRoute, type CalliopeMessages } from '@/lib/ui/theme-editor/calliope-client';

import { RealtimeService } from '../../../data/realtime.service';
import { RUN_POLL_MS } from '../../../data/stop-turn';

export function injectCalliopeChats(draftId: () => string) {
  return injectQuery(() => ({
    queryKey: queryKeys.calliope.byDraft(draftId()),
    queryFn: ({ signal }) => fetchCalliopeChats(draftId(), signal),
  }));
}

export function injectCalliopeMessages(chatId: () => string | null) {
  const realtime = inject(RealtimeService);
  return injectQuery(() => ({
    queryKey: queryKeys.calliope.messages(chatId() ?? ''),
    queryFn: ({ signal }) => fetchCalliopeMessages(chatId(), signal),
    enabled: chatId() !== null,
    refetchInterval: (query: { state: { data?: CalliopeMessages } }) => realtime.refetchInterval(query.state.data?.runOpen ? RUN_POLL_MS : false),
  }));
}

/**
 * What a Send would do with an attached picture now, as the server decides it
 * (#657): her model reads it, a named describer writes a description instead,
 * or no one can. Asked only while a picture waits in the composer; calls no
 * provider. The chat is null before the conversation is opened.
 */
export function injectCalliopePictureRoute(ask: () => { chatId: string | null; tried: readonly string[]; enabled: boolean }) {
  return injectQuery(() => {
    const { chatId, tried, enabled } = ask();
    return {
      queryKey: queryKeys.calliope.pictureRoute(chatId ?? '', tried),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchCalliopePictureRoute(chatId, tried, signal),
      enabled,
    };
  });
}
