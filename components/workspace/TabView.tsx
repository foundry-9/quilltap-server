'use client'

/**
 * TabView — renders the surface for a workspace tab by its `kind`.
 *
 * Lazy-mount, then keep alive: a tab's view does not mount until the tab is
 * first activated; once mounted it is never unmounted by a tab switch (the host
 * hides inactive tabs with CSS). This is what lets a streaming Salon survive
 * tab switches without touching its SSE hooks. See
 * `docs/developer/features/complete/tabbed-workspace.md`.
 *
 * The view for each kind comes from the `WorkspaceViewsProvider` around the
 * host (`components/workspace/view-map.tsx`; the map is
 * `app/workspace/views.tsx`), so this file imports no view.
 *
 * @module components/workspace/TabView
 */

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { PaneId, WorkspaceTab } from '@/lib/workspace/types'
import { tabActivationQueryKeys } from '@/lib/workspace/tab-refetch'
import {
  WorkspaceTabProvider,
  WorkspaceTabVisibilityProvider,
  useOnTabActivated,
} from '@/components/workspace/workspace-tab-context'
import { TabToolbarProvider } from '@/components/workspace/tab-toolbar'
import { DialogPaneProvider } from '@/components/workspace/pane-dialog-layer'
import { useWorkspaceViews } from '@/components/workspace/view-map'

/**
 * Refreshes a tab's TanStack Query reads when the tab is navigated back to.
 * The kind→key-prefixes map lives in `lib/workspace/tab-refetch.ts`; views
 * that fetch outside TanStack Query re-run their own loads via
 * `useOnTabActivated` instead.
 */
function TabActivationInvalidator({ tab }: { tab: WorkspaceTab }) {
  const queryClient = useQueryClient()
  useOnTabActivated(() => {
    for (const queryKey of tabActivationQueryKeys(tab)) {
      void queryClient.invalidateQueries({ queryKey })
    }
  })
  return null
}

export function TabView({
  tab,
  pane,
  active,
  visible,
}: {
  tab: WorkspaceTab
  /** The pane the tab is in: its dialogs cover that pane (#645). */
  pane: PaneId
  active: boolean
  /** The tab is its pane's active tab (actually on screen — `active` also
   * covers a hidden Salon mounted only to portal into a child tab). */
  visible: boolean
}) {
  // Latch: mount on first activation, never unmount thereafter. Adjusting state
  // during render is React's sanctioned pattern for deriving from a prop
  // without an effect (re-renders immediately, nothing is committed in between).
  const [everActive, setEverActive] = useState(active)
  if (active && !everActive) {
    setEverActive(true)
  }
  const views = useWorkspaceViews()

  if (!everActive) return null
  return (
    <WorkspaceTabProvider tabId={tab.id}>
      <WorkspaceTabVisibilityProvider visible={visible}>
        <DialogPaneProvider pane={pane} shown={visible}>
          <TabToolbarProvider tabId={tab.id}>
            <TabActivationInvalidator tab={tab} />
            {views[tab.kind](tab)}
          </TabToolbarProvider>
        </DialogPaneProvider>
      </WorkspaceTabVisibilityProvider>
    </WorkspaceTabProvider>
  )
}
