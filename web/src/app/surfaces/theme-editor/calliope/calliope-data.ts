/**
 * Calliope's conversations about a draft, as the app reads them. The port of
 * the hooks in `components/theme-editor/calliope/api.ts`, over the requests
 * in `lib/ui/theme-editor/calliope-client.ts`. Every function is called in an
 * injection context, and its arguments are functions that read signals.
 */

import { injectQuery } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import { fetchCalliopeChats, fetchCalliopeMessages, fetchCalliopePictureRoute } from '@/lib/ui/theme-editor/calliope-client';

export function injectCalliopeChats(draftId: () => string) {
  return injectQuery(() => ({
    queryKey: queryKeys.calliope.byDraft(draftId()),
    queryFn: ({ signal }) => fetchCalliopeChats(draftId(), signal),
  }));
}

export function injectCalliopeMessages(chatId: () => string | null) {
  return injectQuery(() => ({
    queryKey: queryKeys.calliope.messages(chatId() ?? ''),
    queryFn: ({ signal }) => fetchCalliopeMessages(chatId(), signal),
    enabled: chatId() !== null,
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
