'use client'

/**
 * Drops restored tabs whose chat no longer exists (#663).
 *
 * The saved layout is read before the browser knows which chats this instance
 * holds, so a Salon, terminal or document tab can come back for a chat that
 * was deleted, or that belonged to another instance served from this origin
 * before layouts were scoped. Once the layout is hydrated this asks the
 * server, once, which of the restored tabs' chats exist (`GET
 * /api/v1/chats?action=existing`) and closes the tabs of the ones that do not;
 * closing a Salon tab closes its terminal and document tabs with it. A tab
 * opened after hydration is never checked here: it was opened from a chat that
 * exists. A failed check closes nothing.
 *
 * @module components/workspace/WorkspaceDeadChatTabs
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useWorkspace } from '@/components/providers/workspace-provider'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import type { WorkspaceTab } from '@/lib/workspace/types'
import { chatIdOfTab, deadChatTabIds, existingChatsUrl, restoredChatIds } from '@/lib/workspace/dead-chat-tabs'

// Moved to `lib/workspace/` so the Angular workspace shares it (5.0 port, A6).
export { chatIdOfTab }

export function WorkspaceDeadChatTabs() {
  const { hydrated, state, closeTab } = useWorkspace()
  // The tabs as hydrated, captured once: later tabs need no check.
  const [restored, setRestored] = useState<WorkspaceTab[] | null>(null)
  if (hydrated && restored === null) setRestored(Object.values(state.tabs))

  const chatIds = useMemo(() => restoredChatIds(restored), [restored])

  const { data } = useQuery({
    queryKey: queryKeys.chats.existing(chatIds),
    queryFn: () => apiFetch<{ ids: string[] }>(existingChatsUrl(chatIds)),
    enabled: chatIds.length > 0,
    staleTime: Infinity,
    retry: false,
  })

  const prunedRef = useRef(false)
  useEffect(() => {
    if (!data || prunedRef.current) return
    prunedRef.current = true
    for (const tabId of deadChatTabIds(restored, data.ids)) closeTab(tabId)
  }, [data, restored, closeTab])

  return null
}
