'use client'

/**
 * The Tabbed Workspace route.
 *
 * Hosts the two-pane tab workspace inside the existing AppLayout shell. Renders
 * every open tab kept-alive across a draggable two-pane split. The address is
 * `/workspace?open=…` for the tab in front, read and written by
 * {@link WorkspaceAddress}: an old per-surface route redirects here with that
 * query, and a reload or a pasted address lands on the tab it names.
 */

import { Suspense } from 'react'
import { EnsureWorkspaceProviders } from '@/components/workspace/WorkspaceProviders'
import { WorkspaceHost } from '@/components/workspace/WorkspaceHost'
import { WorkspaceAddress } from '@/components/workspace/WorkspaceAddress'

export default function WorkspacePage() {
  // AppLayout normally provides the workspace store; this wrapper reuses it.
  return (
    <EnsureWorkspaceProviders>
      <Suspense fallback={null}>
        <WorkspaceAddress />
      </Suspense>
      <WorkspaceHost />
    </EnsureWorkspaceProviders>
  )
}
