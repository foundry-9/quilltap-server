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

const CHAT_TAB_KINDS = new Set(['salon', 'terminal', 'document'])
const MAX_CHECKED = 200

/** The chat a restored tab belongs to, if it is a chat tab. */
export function chatIdOfTab(tab: WorkspaceTab): string | null {
  if (!CHAT_TAB_KINDS.has(tab.kind)) return null
  const chatId = (tab.payload as { chatId?: unknown } | undefined)?.chatId
  return typeof chatId === 'string' && chatId ? chatId : null
}

export function WorkspaceDeadChatTabs() {
  const { hydrated, state, closeTab } = useWorkspace()
  // The tabs as hydrated, captured once: later tabs need no check.
  const [restored, setRestored] = useState<WorkspaceTab[] | null>(null)
  if (hydrated && restored === null) setRestored(Object.values(state.tabs))

  const chatIds = useMemo(() => {
    const ids = new Set<string>()
    for (const tab of restored ?? []) {
      const id = chatIdOfTab(tab)
      if (id) ids.add(id)
    }
    // The route answers at most 200 ids at a time; a layout with more chat
    // tabs than that is checked only in part.
    return [...ids].slice(0, MAX_CHECKED)
  }, [restored])

  const { data } = useQuery({
    queryKey: queryKeys.chats.existing(chatIds),
    queryFn: () => apiFetch<{ ids: string[] }>(`/api/v1/chats?action=existing&ids=${encodeURIComponent(chatIds.join(','))}`),
    enabled: chatIds.length > 0,
    staleTime: Infinity,
    retry: false,
  })

  const prunedRef = useRef(false)
  useEffect(() => {
    if (!data || prunedRef.current) return
    prunedRef.current = true
    const existing = new Set(data.ids)
    for (const tab of restored ?? []) {
      const chatId = chatIdOfTab(tab)
      // A child tab goes with its Salon tab; close only the top of each chain.
      if (chatId && !existing.has(chatId) && !tab.parentTabId) closeTab(tab.id)
    }
    for (const tab of restored ?? []) {
      const chatId = chatIdOfTab(tab)
      if (chatId && !existing.has(chatId) && tab.parentTabId) closeTab(tab.id)
    }
  }, [data, restored, closeTab])

  return null
}
