'use client'

/**
 * Calliope's conversations about a draft, as the editor reads and writes them
 * (`/api/v1/calliope`, Calliope Live, Spec J Stage 3). One read hook per list
 * (conversations by draft, one conversation's messages and proposals), and the
 * actions on a proposal. Keep and Try return what the editor needs; neither
 * writes the draft — the editor does, through its own edit path.
 *
 * @module components/theme-editor/calliope/api
 */

import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { fetchCalliopeChats, fetchCalliopeMessages, fetchCalliopePictureRoute } from '@/lib/ui/theme-editor/calliope-client'

// Her routes, their shapes and the actions are shared with the Angular app.
export * from '@/lib/ui/theme-editor/calliope-client'

export function useCalliopeChats(draftId: string) {
  return useQuery({
    queryKey: queryKeys.calliope.byDraft(draftId),
    queryFn: ({ signal }) => fetchCalliopeChats(draftId, signal),
  })
}

export function useCalliopeMessages(chatId: string | null) {
  return useQuery({
    queryKey: queryKeys.calliope.messages(chatId ?? ''),
    queryFn: ({ signal }) => fetchCalliopeMessages(chatId, signal),
    enabled: !!chatId,
  })
}

/**
 * What a Send would do with an attached picture now, as the server decides it
 * (#657): her model reads it, a named describer writes a description instead,
 * or no one can. Asked only while a picture waits in the composer; calls no
 * provider. `chatId` is null before the conversation is opened.
 */
export function useCalliopePictureRoute(chatId: string | null, tried: readonly string[], enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.calliope.pictureRoute(chatId ?? '', tried),
    queryFn: ({ signal }) => fetchCalliopePictureRoute(chatId, tried, signal),
    enabled,
  })
}
