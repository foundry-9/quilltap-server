'use client'

/**
 * The workspace view map: which view a tab of each kind renders.
 *
 * `TabView` draws `views[tab.kind](tab)` from the map this context carries; it
 * never imports a view itself. The map is built in `app/workspace/views.tsx`
 * (`WORKSPACE_VIEWS`) and handed in by `app/workspace/page.tsx`, so
 * `components/` names `app/` nowhere (refactor-4-17-layering.md §5.8). The map
 * is a mapped type over `TabKind`: a kind added to the type without a view is
 * a compile error in `app/workspace/views.tsx`.
 *
 * @module components/workspace/view-map
 */

import { createContext, useContext, type ReactNode } from 'react'
import type { TabKind, WorkspaceTab } from '@/lib/workspace/types'

/** One renderer per tab kind; a missing kind does not compile. */
export type WorkspaceViewMap = { [K in TabKind]: (tab: WorkspaceTab) => ReactNode }

const WorkspaceViewsContext = createContext<WorkspaceViewMap | null>(null)

export function WorkspaceViewsProvider({ views, children }: { views: WorkspaceViewMap; children: ReactNode }) {
  return <WorkspaceViewsContext.Provider value={views}>{children}</WorkspaceViewsContext.Provider>
}

/**
 * The view map of the enclosing {@link WorkspaceViewsProvider}. Throws outside
 * one: a workspace host mounted without its views is a wiring mistake, not a
 * state to render around.
 */
export function useWorkspaceViews(): WorkspaceViewMap {
  const views = useContext(WorkspaceViewsContext)
  if (!views) {
    throw new Error('useWorkspaceViews must be used inside a WorkspaceViewsProvider (mounted by app/workspace/page.tsx)')
  }
  return views
}
