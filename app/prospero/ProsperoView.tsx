'use client'

/**
 * Projects List Page
 *
 * Displays all user projects with counts and actions.
 */

import { useState, type ReactNode } from 'react'
import { useProjects } from './hooks/useProjects'
import { ProjectsGrid, CreateProjectDialog } from './components'
import { showConfirmation } from '@/lib/alert'
import { useSubsystemBackgroundStyle } from '@/components/providers/theme-provider'
import { useOnTabActivated } from '@/components/workspace/workspace-tab-context'
import { useInTabDrilldown } from '@/components/workspace/useInTabDrilldown'
import dynamic from 'next/dynamic'
import { PageTitle } from '@/components/layout/PageTitle'

// Lazy so the list bundle doesn't pull in the detail (and its Lexical editors)
// until a project is actually opened in place.
const ProjectDetailView = dynamic(
  () => import('./[id]/ProjectDetailView').then((m) => m.ProjectDetailView),
  { ssr: false, loading: () => <p className="qt-section-title p-6">Loading project…</p> }
)

export interface ProsperoViewProps {
  /** Deep-link target: open with this project's detail shown (workspace tab only). */
  initialProjectId?: string
}

export function ProsperoView({ initialProjectId }: ProsperoViewProps = {}) {
  const { projects, loading, error, fetchProjects, createProject, deleteProject } = useProjects()
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  // In a workspace tab, drilling into a project renders in place (keep-alive).
  const {
    inTab,
    selectedId: selectedProjectId,
    setSelectedId: setSelectedProjectId,
  } = useInTabDrilldown(initialProjectId)

  // Navigating back to this tab refreshes the list in place (a cached list
  // stays on screen, so an in-place project detail stays mounted).
  useOnTabActivated(() => {
    void fetchProjects()
  })

  const handleCreate = async (name: string, description: string | null) => {
    const result = await createProject(name, description)
    if (result) {
      setCreateDialogOpen(false)
    }
  }

  const handleDelete = async (projectId: string) => {
    const confirmed = await showConfirmation({
      body: 'Strike this project from the ledger? Its chats and files are set loose, not deleted, but the project itself cannot be brought back.',
      confirmLabel: 'Delete project',
      tone: 'danger',
    })
    if (confirmed) await deleteProject(projectId)
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-lg qt-text">Loading projects...</p>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-lg qt-text-destructive">Error: {error}</p>
      </div>
    )
  }

  // Workspace tab, drilled into a project: render its detail in place. Keyed
  // by the id so a deep link that swaps the project remounts the detail; a
  // reused instance would keep the previous project's draft and dialog state
  // (and Save would write that draft to the new project).
  if (inTab && selectedProjectId) {
    return (
      <ProjectDetailView
        key={selectedProjectId}
        projectId={selectedProjectId}
        onBack={() => setSelectedProjectId(null)}
      />
    )
  }

  return (
    <ProsperoListShell>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b qt-border-default/60 pb-6">
        <PageTitle kind="prospero" className="qt-heading-1 leading-tight" />
        <button
          onClick={() => setCreateDialogOpen(true)}
          className="qt-button qt-button-primary"
        >
          Create Project
        </button>
      </div>

      <ProjectsGrid
        projects={projects}
        onCreateClick={() => setCreateDialogOpen(true)}
        onDeleteClick={(projectId) => void handleDelete(projectId)}
        onOpenProject={inTab ? setSelectedProjectId : undefined}
      />

      <CreateProjectDialog
        open={createDialogOpen}
        onClose={() => setCreateDialogOpen(false)}
        onSubmit={handleCreate}
      />
    </ProsperoListShell>
  )
}

/**
 * The list view's page shell, carrying the Prospero subsystem background.
 *
 * This lives in its own component so the subsystem background — which reports
 * itself to the workspace backdrop — is *unmounted* while a project detail is
 * shown in place. The registry keys on the tab id, and the list and the detail
 * it drills into share one tab, so a reporter left mounted in ProsperoView
 * would leave the subsystem image parked under that key: exactly how the
 * project background stopped following `backgroundDisplayMode` (bug 80).
 * Keeping one reporter alive at a time makes the winner unambiguous instead of
 * a race between two effects.
 */
function ProsperoListShell({ children }: { children: ReactNode }) {
  const bgStyle = useSubsystemBackgroundStyle('prospero')
  return (
    <div className="qt-page-container qt-text" style={bgStyle}>
      {children}
    </div>
  )
}
