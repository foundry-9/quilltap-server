'use client'

/**
 * WorkspaceProviders — the workspace store + registries, mounted once.
 *
 * These live in `AppLayout` (the root
 * layout, which never unmounts across navigation), so the shared left rail and
 * the page content both read the same store and in-app navigation is pure
 * `openTab` with full keep-alive — no route change, no remount.
 *
 * {@link EnsureWorkspaceProviders} is idempotent: if a WorkspaceProvider is
 * already above it (the app-level case) it renders children as-is; otherwise it
 * provides its own. This prevents two nested stores with divergent state.
 *
 * @module components/workspace/WorkspaceProviders
 */

import type { ReactNode } from 'react'
import {
  WorkspaceProvider,
  useWorkspaceOptional,
} from '@/components/providers/workspace-provider'
import { TabToolbarRegistryProvider, WorkspaceToolbarBridge } from '@/components/workspace/tab-toolbar'
import { WorkspacePortalRegistryProvider } from '@/components/workspace/workspace-tab-context'
import { WorkspaceDialogLayer } from '@/components/workspace/pane-dialog-layer'
import { WorkspaceBackdropProvider } from '@/components/workspace/workspace-backdrop'
import { WorkspaceLinkInterceptor } from '@/components/workspace/WorkspaceLinkInterceptor'
import { NewChatProvider } from '@/components/providers/new-chat-provider'
import { HelpChatWorkspaceBridge } from '@/components/providers/help-chat-provider'
import { useSession } from '@/components/providers/session-provider'
import { WorkspaceDeadChatTabs } from '@/components/workspace/WorkspaceDeadChatTabs'

export function WorkspaceProviders({ children }: { children: ReactNode }) {
  // The saved layout is this instance's own (#663): it is keyed by the
  // instance's id, so the layout waits for the session to name it.
  const { data: session, status } = useSession()
  return (
    <WorkspaceProvider instanceId={session?.instanceId ?? null} scopePending={status !== 'authenticated'}>
      {/* Restored tabs whose chat is gone are closed once the layout loads. */}
      <WorkspaceDeadChatTabs />
      <TabToolbarRegistryProvider>
        <WorkspacePortalRegistryProvider>
          {/* Where each pane's dialogs open (#645): read from the panes'
              dialog hosts and the layout, published to the app layout's
              DialogLayerProvider for the dialogs it mounts outside. */}
          <WorkspaceDialogLayer>
            <WorkspaceBackdropProvider>
              {/* NewChatProvider is inside WorkspaceProvider so its modal's
                  useWorkspaceNavigate opens a tab in place; the interceptor (a
                  child) opens it for /salon/new links. The dialog closes the
                  moment the chat exists — the Salon runs the opening. */}
              <NewChatProvider>
                {/* Keep every in-app link keep-alive-safe while in the workspace. */}
                <WorkspaceLinkInterceptor />
                {/* Surface the focused tab's contextual toolbar into the global
                    header (mounted above the tab tree, so it targets the global
                    page toolbar, not a per-tab one). */}
                <WorkspaceToolbarBridge />
                {/* Tell the help chat which tab is in front: the pathname is
                    always /workspace, so it cannot tell on its own (#247). */}
                <HelpChatWorkspaceBridge />
                {children}
              </NewChatProvider>
            </WorkspaceBackdropProvider>
          </WorkspaceDialogLayer>
        </WorkspacePortalRegistryProvider>
      </TabToolbarRegistryProvider>
    </WorkspaceProvider>
  )
}

export function EnsureWorkspaceProviders({ children }: { children: ReactNode }) {
  const existing = useWorkspaceOptional()
  if (existing) return <>{children}</>
  return <WorkspaceProviders>{children}</WorkspaceProviders>
}
