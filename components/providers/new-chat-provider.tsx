'use client'

/**
 * NewChatProvider — opens the new-chat experience as an app-level modal so the
 * "Start a chat" entry points don't navigate to the full-page `/salon/new`
 * route (which, inside the workspace, would remount everything and tear down a
 * streaming Salon). It is mounted INSIDE the workspace providers so the modal's
 * `useNewChat` → `useWorkspaceNavigate` opens the new chat as a tab in place.
 *
 * `open(opts)` is the only way the dialog appears: the
 * {@link WorkspaceLinkInterceptor} calls it for `/salon/new` links (including
 * autonomous-room creation, `?autonomous=1`), and the character page, the
 * homepage card and the Salon's Continue Elsewhere call it directly. Closing
 * the dialog just unmounts it, so the operator stays wherever they opened it.
 * Outside the workspace, callers fall back to the `/salon/new` page.
 *
 * The dialog covers the workspace pane that asked for it (#645): `open` called
 * from inside a tab (the Salon, the character page, a homepage card) carries
 * that tab, so the dialog follows it; called from outside one (a link, the
 * rail, the address) it takes the pane of the element holding focus, else the
 * focused pane, read at the moment it opens.
 *
 * @module components/providers/new-chat-provider
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { NewChatModal } from '@/components/new-chat/NewChatModal'
import { DialogOriginScope, useCaptureDialogOrigin } from '@/components/workspace/pane-dialog-layer'
import { useWorkspaceTabId } from '@/components/workspace/workspace-tab-context'
import type { DialogOrigin } from '@/components/ui/dialog-routing'
import type { ConciergeState } from '@/lib/concierge/chat-override'
import type { TimestampConfig } from '@/lib/schemas/types'

export interface NewChatModalOptions {
  characterId?: string
  characterName?: string
  projectId?: string
  continuationFromChatId?: string
  initialSelectedCharacterIds?: string[]
  /** The characters the operator played in the source chat (continuation mode). */
  initialUserCharacterIds?: string[]
  initialImageProfileId?: string | null
  initialAvatarGenerationEnabled?: boolean
  /** Timestamp config to pre-fill (continuation mode). */
  initialTimestampConfig?: TimestampConfig | null
  /** Concierge state to pre-fill (continuation mode). */
  initialConciergeState?: ConciergeState | null
  /** Open in autonomous-room creation mode. */
  autonomous?: boolean
}

interface NewChatContextValue {
  open: (opts?: NewChatModalOptions) => void
}

interface NewChatProviderValue {
  /** Opens the dialog for the tab that asked (null: read where focus is). */
  openFrom: (opts: NewChatModalOptions, tabId: string | null) => void
}

const NewChatContext = createContext<NewChatProviderValue | null>(null)

export function NewChatProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<{ opts: NewChatModalOptions; origin: DialogOrigin | null } | null>(null)
  const captureOrigin = useCaptureDialogOrigin()

  const openFrom = useCallback(
    (next: NewChatModalOptions, tabId: string | null) => setRequest({ opts: next, origin: captureOrigin(tabId) }),
    [captureOrigin],
  )
  const close = useCallback(() => setRequest(null), [])

  const value = useMemo<NewChatProviderValue>(() => ({ openFrom }), [openFrom])
  const opts = request?.opts ?? null

  return (
    <NewChatContext.Provider value={value}>
      {children}
      {opts && (
        <DialogOriginScope origin={request?.origin ?? null}>
          <NewChatModal
            onClose={close}
            characterId={opts.characterId}
            characterName={opts.characterName}
            projectId={opts.projectId}
            continuationFromChatId={opts.continuationFromChatId}
            initialSelectedCharacterIds={opts.initialSelectedCharacterIds}
            initialUserCharacterIds={opts.initialUserCharacterIds}
            initialImageProfileId={opts.initialImageProfileId}
            initialAvatarGenerationEnabled={opts.initialAvatarGenerationEnabled}
            initialTimestampConfig={opts.initialTimestampConfig}
            initialConciergeState={opts.initialConciergeState}
            autonomous={opts.autonomous}
          />
        </DialogOriginScope>
      )}
    </NewChatContext.Provider>
  )
}

/**
 * Returns the new-chat modal controller, or null outside the provider. Its
 * `open` remembers the workspace tab the caller is in, so the dialog covers
 * that tab's pane.
 */
export function useNewChatModalOptional(): NewChatContextValue | null {
  const ctx = useContext(NewChatContext)
  const tabId = useWorkspaceTabId()
  return useMemo<NewChatContextValue | null>(
    () => (ctx ? { open: (opts: NewChatModalOptions = {}) => ctx.openFrom(opts, tabId) } : null),
    [ctx, tabId],
  )
}
