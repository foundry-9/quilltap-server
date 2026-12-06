'use client'

/**
 * WorkspaceIntent
 *
 * Consumes a transient `?open=` intent on the `/workspace` URL — opening (or
 * focusing) the requested tab — then strips the params so the resting URL is a
 * clean `/workspace`. This is the target the old per-surface routes redirect to
 * (Phase 6) and a convenient way to deep-link a tab.
 *
 * Examples:
 *   /workspace?open=aurora
 *   /workspace?open=salon&chatId=abc
 *   /workspace?open=salon&chatId=abc&msg=def   (scrolls to message def)
 *   /workspace?open=settings&tab=system&section=memory
 *
 * @module components/workspace/WorkspaceIntent
 */

import { useEffect, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useWorkspace } from '@/components/providers/workspace-provider'
import { useNewChatModalOptional } from '@/components/providers/new-chat-provider'
import { requestMessageReveal } from '@/lib/chat/message-navigation'
import { TAB_KINDS, standaloneDocKey, type DocumentStandaloneTabPayload, type TabKind } from '@/lib/workspace/types'
import { resolveCharacterPageSection } from '@/lib/characters/page-sections'

const OPENABLE_KINDS: ReadonlySet<TabKind> = new Set<TabKind>(TAB_KINDS)

const CHAT_KINDS: ReadonlySet<TabKind> = new Set<TabKind>(['salon', 'terminal', 'document'])

export function WorkspaceIntent() {
  const { openTab, hydrated } = useWorkspace()
  const openNewChat = useNewChatModalOptional()?.open
  const router = useRouter()
  const searchParams = useSearchParams()
  // The intent last acted on, by its full query string; null once the URL is
  // back to a bare /workspace. A boolean latch here dropped every intent after
  // the first while the component stayed mounted (#467), so a second
  // `/settings?section=…` link focused The Foundry without moving it.
  const handledRef = useRef<string | null>(null)

  useEffect(() => {
    // Wait for localStorage hydration first: applying the intent before the
    // provider's hydrate effect runs would let the subsequent REPLACE_STATE
    // clobber the just-opened tab (effects run child-first).
    if (!hydrated) return
    const open = searchParams.get('open')
    if (!open) {
      handledRef.current = null
      return
    }
    const intentKey = searchParams.toString()
    // A re-render before the strip below lands sees the same intent: skip it.
    if (handledRef.current === intentKey) return
    handledRef.current = intentKey

    // `open=new-chat` (the /salon/new redirect) is a modal, not a tab.
    if (open === 'new-chat') {
      openNewChat?.({
        projectId: searchParams.get('projectId') ?? undefined,
        characterId: searchParams.get('characterId') ?? undefined,
        autonomous: searchParams.get('autonomous') === '1',
      })
      router.replace('/workspace')
      return
    }

    // `character-view` / `character-edit` are the retired kinds of the one
    // character page; an old `?open=` link still lands on it.
    const kind = (open === 'character-view' || open === 'character-edit' ? 'character' : open) as TabKind
    if (OPENABLE_KINDS.has(kind)) {
      const chatId = searchParams.get('chatId') || undefined
      const tab = searchParams.get('tab') || undefined
      const section = searchParams.get('section') || undefined
      const characterId = searchParams.get('characterId') || undefined

      let payload: unknown
      if (CHAT_KINDS.has(kind)) payload = chatId ? { chatId } : undefined
      else if (kind === 'settings') {
        payload = {
          group: searchParams.get('group') || undefined,
          tab,
          section,
          persona: searchParams.get('persona') || undefined,
          q: searchParams.get('q') || undefined,
          provider: searchParams.get('provider') || undefined,
        }
      }
      else if (kind === 'custom-tools') {
        const mountPointId = searchParams.get('mount') || undefined
        const path = searchParams.get('path') || undefined
        const create = searchParams.get('new') === '1' || undefined
        payload = mountPointId || path || create ? { mountPointId, path, create } : undefined
      }
      else if (kind === 'theme-editor') {
        const draftId = searchParams.get('draft') || undefined
        payload = draftId ? { draftId } : undefined
      }
      else if (kind === 'wardrobe') payload = characterId ? { characterId } : undefined
      else if (kind === 'inventory') payload = characterId ? { characterId } : undefined
      else if (kind === 'atlas') {
        const projectId = searchParams.get('projectId') || undefined
        payload = characterId || projectId ? { ...(characterId && { characterId }), ...(projectId && { projectId }) } : undefined
      }
      else if (kind === 'character') {
        const sectionId = resolveCharacterPageSection(section, tab)
        payload = characterId ? { characterId, ...(sectionId ? { section: sectionId } : {}) } : undefined
      }
      else if (kind === 'prospero') {
        const projectId = searchParams.get('projectId') || undefined
        payload = projectId ? { projectId } : undefined
      }
      else if (kind === 'scriptorium') {
        const storeId = searchParams.get('storeId') || undefined
        payload = storeId ? { storeId } : undefined
      }
      else if (kind === 'aurora') {
        const groupId = searchParams.get('groupId') || undefined
        payload = groupId ? { groupId } : undefined
      }
      else if (kind === 'document-standalone') {
        // Standalone Document Mode deep-link (the sidebar's legacy-shell path).
        const scope: DocumentStandaloneTabPayload['scope'] =
          searchParams.get('scope') === 'document_store' ? 'document_store' : 'general'
        const filePath = searchParams.get('filePath') || undefined
        const mountPoint = searchParams.get('mountPoint') || undefined
        const targetFolder = searchParams.get('targetFolder') || undefined
        payload = {
          docKey: standaloneDocKey(scope, mountPoint ?? null, filePath),
          scope,
          mountPoint: mountPoint ?? null,
          filePath,
          targetFolder,
        } satisfies DocumentStandaloneTabPayload
      }

      // Chat-bound kinds need a chatId and the character editor/detail needs a
      // characterId; skip opening when the required id is missing.
      const missingChatId = CHAT_KINDS.has(kind) && !chatId
      const missingCharacterId = kind === 'character' && !characterId
      if (!missingChatId && !missingCharacterId) {
        if (kind === 'terminal' && chatId) {
          // A terminal tab is a portal fed by its Salon view — open (and mount)
          // the conversation first, then the terminal as its child tab.
          const salonTabId = openTab('salon', { chatId })
          const sessionId = searchParams.get('sessionId') || undefined
          openTab('terminal', { chatId, sessionId }, { parentTabId: salonTabId })
        } else {
          openTab(kind, payload)
          // The character page's `?action=chat` deep-link: also pop the
          // new-chat modal with the character preselected (legacy-page parity).
          if (kind === 'character' && characterId && searchParams.get('action') === 'chat') {
            openNewChat?.({ characterId })
          }
          // `/salon/<id>?msg=<messageId>` (a Message search result) arrives
          // here through the old-route redirect: scroll that chat to it.
          const messageId = searchParams.get('msg')
          if (kind === 'salon' && chatId && messageId) {
            requestMessageReveal(chatId, messageId)
          }
        }
      }
    }

    // Strip the intent params; keep the resting URL clean.
    router.replace('/workspace')
  }, [hydrated, searchParams, openTab, openNewChat, router])

  return null
}
