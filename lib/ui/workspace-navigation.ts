/**
 * Opening things in the workspace from an address: the two functions both
 * workspace stores call (React's provider, the Angular service). They sit in
 * the ui layer because a Salon link may also ask its chat to reveal a message
 * (`lib/chat/message-navigation.ts`).
 *
 * - {@link openHrefInWorkspace}: what "go to this href" means inside the
 *   workspace. The one place an in-app href becomes a tab: the delegated
 *   anchor handler and the programmatic one both call it once they have
 *   decided they are on the workspace surface. Returns `false` when the href
 *   has no tab equivalent, so the caller lets the ordinary navigation happen.
 *   Beyond the tab itself: a Salon href's `?msg=` asks that chat to reveal a
 *   message (a one-off request, not part of the tab), and, when the caller can
 *   open the New Chat modal, a character href's `?action=chat` pops it with
 *   the character preselected.
 * - {@link applyWorkspaceIntent}: open or focus what a `/workspace?open=…`
 *   address names (the workspace address's one reader calls it).
 *
 * Moved from `components/workspace/open-href-in-workspace.ts` and
 * `components/workspace/WorkspaceAddress.tsx` (5.0 port, A6).
 *
 * @module lib/ui/workspace-navigation
 */

import { characterChatActionFromHref, parseHrefToIntent } from '@/lib/navigation/route-to-intent'
import {
  findStandaloneDocumentTab,
  type NewChatIntentPayload,
  type WorkspaceIntent,
} from '@/lib/navigation/workspace-address'
import { requestMessageReveal, revealRequestFromSalonHref } from '@/lib/chat/message-navigation'
import type { DocumentStandaloneTabPayload, WorkspaceTab } from '@/lib/workspace/types'
import { tabIdentity } from '@/lib/workspace/workspace-reducer'
import type { OpenTab } from '@/lib/workspace/workspace-store'

export function openHrefInWorkspace(
  href: string,
  openTab: OpenTab,
  openNewChat?: (options: { characterId?: string }) => void,
): boolean {
  const intent = parseHrefToIntent(href)
  if (!intent) return false
  openTab(intent.kind, intent.payload)
  if (openNewChat) {
    const chatCharacterId = characterChatActionFromHref(href)
    if (chatCharacterId) openNewChat({ characterId: chatCharacterId })
  }
  const reveal = revealRequestFromSalonHref(href)
  if (reveal) requestMessageReveal(reveal.chatId, reveal.messageId)
  return true
}

/** Open or focus what an intent names. */
export function applyWorkspaceIntent(
  intent: WorkspaceIntent,
  tabs: Record<string, WorkspaceTab>,
  openTab: OpenTab,
  openNewChat: ((options: NewChatIntentPayload | { characterId: string }) => void) | undefined,
): void {
  if (intent.kind === 'new-chat') {
    openNewChat?.(intent.payload as NewChatIntentPayload)
    return
  }

  const { kind, payload, extras } = intent
  const chatId = (payload as { chatId?: string } | undefined)?.chatId

  switch (kind) {
    case 'terminal': {
      // A terminal tab is a portal fed by its Salon view: open (and mount)
      // the conversation first, then the terminal as its child tab.
      const salonTabId = openTab('salon', { chatId })
      openTab('terminal', payload, { parentTabId: salonTabId })
      return
    }
    case 'document': {
      // Focus the document tab if it is open (keeping its cached title);
      // otherwise open its conversation, which reopens its documents itself.
      const identity = tabIdentity({ kind, payload })
      const existing = Object.values(tabs).find((t) => tabIdentity(t) === identity)
      if (existing) openTab(kind, existing.payload)
      else openTab('salon', { chatId })
      return
    }
    case 'document-standalone': {
      const existing = findStandaloneDocumentTab(tabs, payload as DocumentStandaloneTabPayload)
      openTab(kind, existing ? existing.payload : payload)
      return
    }
    default:
      openTab(kind, payload)
  }

  // The character page's `?action=chat` deep link also pops the New Chat
  // modal with the character preselected.
  const characterId = (payload as { characterId?: string } | undefined)?.characterId
  if (kind === 'character' && characterId && extras.action === 'chat') {
    openNewChat?.({ characterId })
  }
  // `/salon/<id>?msg=<messageId>` (a Message search result) arrives through
  // the old-route redirect: scroll that chat to it.
  if (kind === 'salon' && chatId && extras.msg) {
    requestMessageReveal(chatId, extras.msg)
  }
}
