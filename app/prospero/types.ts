/**
 * Projects Page Types
 *
 * Shared types for the projects list page components.
 */

import type { ProjectSummary as Project } from '@/lib/projects/project-page'

export type { Project }

export interface UseProjectsReturn {
  projects: Project[]
  loading: boolean
  error: string | null
  /** Re-read the list in place (no loading flip). */
  fetchProjects: () => Promise<void>
  createProject: (name: string, description: string | null) => Promise<Project | null>
  deleteProject: (id: string) => Promise<boolean>
}
