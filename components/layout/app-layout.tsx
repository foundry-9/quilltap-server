'use client'

/**
 * App Layout
 *
 * Root layout wrapper with left sidebar and header.
 * Used for authenticated pages.
 *
 * @module components/layout/app-layout
 */

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { useSession } from '@/components/providers/session-provider'
import { PageToolbarProvider } from '@/components/providers/page-toolbar-provider'
import { HelpChatProvider } from '@/components/providers/help-chat-provider'
import { HelpChatDialog } from '@/components/help-chat/HelpChatDialog'
import { ShortcutsDialogHost } from '@/components/keyboard/ShortcutsDialog'
import { BrahmaConsoleProvider } from '@/components/providers/brahma-console-provider'
import { BrahmaConsoleDialog } from '@/components/brahma-console/BrahmaConsoleDialog'
import { BrahmaConsoleLauncher } from '@/components/brahma-console/BrahmaConsoleLauncher'
import { QtapLinkProvider } from '@/components/providers/qtap-link-provider'
import { ThemeFallbackNotice } from '@/components/providers/theme/ThemeFallbackNotice'
import { WardrobeDialogProvider } from '@/components/providers/wardrobe-dialog-provider'
import { WardrobeControlDialog } from '@/components/wardrobe/wardrobe-control-dialog'
import { InventoryDialogProvider } from '@/components/providers/inventory-dialog-provider'
import { InventoryControlDialog } from '@/components/inventory/inventory-control-dialog'
import { AtlasDialogProvider } from '@/components/providers/atlas-dialog-provider'
import { AtlasControlDialog } from '@/components/atlas/atlas-control-dialog'
import { DisguisesDialogProvider } from '@/components/providers/disguises-dialog-provider'
import { DisguisesControlDialog } from '@/components/disguises/disguises-control-dialog'
import { LeftSidebar } from './left-sidebar'
import { PageToolbar } from './page-toolbar'
import FooterWrapper from '@/components/footer-wrapper'
import { StartupProgress, useStartupPhase } from '@/components/loading/StartupProgress'
import { useDictionaryFeed } from '@/lib/spellcheck/useDictionaryFeed'
import { WorkspaceProviders } from '@/components/workspace/WorkspaceProviders'
import { NarrowLayoutProvider } from '@/hooks/useNarrowLayout'
import { NarrowDrawerProvider } from './narrow-drawer'
import { DialogLayerProvider } from '@/components/workspace/pane-dialog-layer'

interface AppLayoutProps {
  children: React.ReactNode
}

/**
 * Inner layout component that uses sidebar context
 */
function AppLayoutInner({ children }: AppLayoutProps) {
  const pathname = usePathname()
  const { data: session, status } = useSession()
  const { phase: startupPhase, settled: startupSettled, everSettling } = useStartupPhase()

  // Don't render layout on auth, setup, or unlock pages
  const isAuthPage = pathname?.startsWith('/auth')
  const isSetupPage = pathname?.startsWith('/setup')
  const isUnlockPage = pathname === '/unlock'

  // The app is displayable once we've polled and the background backfills have
  // settled — or startup failed (errors surface in-app, not via this gate).
  // We hold past `complete` because the server starts serving before the vault
  // backfill / mount rescan finish, and server-rendered pages read empty data
  // in that window (the home dashboard then looks like total data loss).
  const startupResolved =
    startupPhase != null && (startupSettled || startupPhase === 'failed')

  // If the gate actually had to hold during settling, the page underneath was
  // server-rendered with the empty/partial data available mid-settle. A soft
  // router.refresh() does NOT reliably re-run those server components, but a
  // full document reload does (it's exactly what a manual reload does). So once
  // settled we reload once, keeping the progress screen up across it so the
  // empty render never flashes. One-shot: the reloaded page sees `settled`
  // already true (never held), so it neither holds nor reloads again.
  const reloadingAfterSettle =
    everSettling && startupResolved && startupPhase !== 'failed'
  const reloadStartedRef = useRef(false)
  useEffect(() => {
    if (reloadingAfterSettle && !reloadStartedRef.current) {
      reloadStartedRef.current = true
      window.location.reload()
    }
  }, [reloadingAfterSettle])

  // Setup and unlock pages bypass session check entirely (pepper may not be resolved yet)
  if (isSetupPage || isUnlockPage) {
    return (
      <div className="flex flex-col h-screen qt-bg-default qt-text">
        <main className="qt-app-content flex-1 min-h-0 overflow-auto">
          {children}
        </main>
      </div>
    )
  }

  // Show the startup-progress screen while the session resolves, while the
  // server hasn't settled its background work yet, OR while the post-settle
  // reload is in flight (so the empty mid-settle render never flashes).
  const startupNotResolved = startupPhase != null && !startupResolved
  if (status === 'loading' || startupNotResolved || reloadingAfterSettle) {
    return <StartupProgress />
  }

  // Don't show sidebar/header for auth pages or unauthenticated users
  if (isAuthPage || !session) {
    return (
      <div className="flex flex-col h-screen qt-bg-default qt-text">
        <main className="qt-app-content flex-1 min-h-0 overflow-auto">
          {children}
        </main>
      </div>
    )
  }

  // Rail + content. The workspace store and registries live HERE (in the root
  // layout, which never unmounts across navigation) so the shared left rail and
  // the content both read one store and in-app navigation is pure openTab with
  // full keep-alive.
  const railAndContent = (
    <div className="qt-app-layout">
      <a href="#main-content" className="qt-skip-link">Skip to content</a>
      <LeftSidebar />
      <div className="qt-app-main">
        <main id="main-content" tabIndex={-1} className="qt-app-content flex flex-col flex-1 min-h-0 overflow-hidden focus:outline-none">
          <PageToolbar />
          <div className="qt-app-scroll flex-1 min-h-0 overflow-y-auto">
            {children}
          </div>
        </main>
        <FooterWrapper />
      </div>
    </div>
  )

  return (
    // The dialogs mounted here, outside the workspace store (Shortcuts and
    // the item families' dialogs; the Help chat is inside it, #656), open in a workspace pane like every other
    // dialog (#645): the workspace publishes where its panes' dialog hosts
    // are to this provider.
    <DialogLayerProvider>
      <HelpChatProvider>
        <BrahmaConsoleProvider>
          <WardrobeDialogProvider>
            <InventoryDialogProvider>
              <AtlasDialogProvider>
                <DisguisesDialogProvider>
                  <DictionaryFeedMount />
                  <WorkspaceProviders>
                    <ThemeFallbackNotice />
                    <QtapLinkProvider>
                      <NarrowLayoutProvider>
                        <NarrowDrawerProvider>{railAndContent}</NarrowDrawerProvider>
                      </NarrowLayoutProvider>
                    </QtapLinkProvider>
                    {/* Inside the workspace store, so a link followed from the
                        Help chat (help_navigate, a Guide link) opens a tab in
                        place through useWorkspaceNavigate instead of routing
                        the page, which could interrupt a streaming chat in a
                        hidden tab (#656). It is still a floating window: its
                        FloatingDialog portals to the body, window-wide. Its
                        state lives in HelpChatProvider above, and this
                        subtree never remounts across navigation. */}
                    <HelpChatDialog />
                  </WorkspaceProviders>
                  <ShortcutsDialogHost />
                  <BrahmaConsoleDialog />
                  <BrahmaConsoleLauncher />
                  <WardrobeControlDialog />
                  <InventoryControlDialog />
                  <AtlasControlDialog />
                  <DisguisesControlDialog />
                </DisguisesDialogProvider>
              </AtlasDialogProvider>
            </InventoryDialogProvider>
          </WardrobeDialogProvider>
        </BrahmaConsoleProvider>
      </HelpChatProvider>
    </DialogLayerProvider>
  )
}

/**
 * Renderless component that feeds Aurora character names into the Electron
 * shell's custom spellchecker dictionary. Mounts only inside the authenticated
 * branch so the `/api/v1/characters` query doesn't fire on auth pages.
 */
function DictionaryFeedMount() {
  useDictionaryFeed()
  return null
}

/**
 * App Layout component with providers
 */
export function AppLayout({ children }: AppLayoutProps) {
  return (
    <PageToolbarProvider>
      <AppLayoutInner>{children}</AppLayoutInner>
    </PageToolbarProvider>
  )
}
