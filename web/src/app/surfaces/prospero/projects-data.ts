import { computed, inject, type Signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { DeletedFromFilesResponse } from '@/lib/api/contract/responses';
import { withProjectCounts, type ProjectSummary, type ProjectSummaryRow } from '@/lib/projects/project-page';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { deletedText } from '@/lib/ui/still-filed-under';

import { injectProjects } from '../../data/projects';
import { injectLoadFailure } from '../../ui/load-failure';
import { ToastService } from '../../ui/toast.service';

const NO_PROJECTS: ProjectSummary[] = [];

export interface ProsperoProjects {
  projects: Signal<ProjectSummary[]>;
  loading: Signal<boolean>;
  /** Why there is no list to show; null when only a refresh failed. */
  error: Signal<string | null>;
  /** Read the list again in place: what is on screen stays there meanwhile. */
  refresh: () => Promise<void>;
  /** Delete a project; says how it went. */
  deleteProject: (id: string) => Promise<boolean>;
}

/**
 * Prospero's list (the shared read, with the counts lifted out of `_count`) and
 * its delete. A project is made through `NewProjectDialog`.
 */
export function injectProsperoProjects(): ProsperoProjects {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  const query = injectProjects<ProjectSummaryRow, ProjectSummary[]>({ select: withProjectCounts });

  return {
    projects: computed(() => query.data() ?? NO_PROJECTS),
    loading: query.isPending,
    error: injectLoadFailure(query, 'The list of projects', 'Failed to fetch projects'),
    refresh: () => queryClient.invalidateQueries({ queryKey: queryKeys.projects.lists }),
    deleteProject: async (id) => {
      try {
        const { owedBy } = await apiFetch<DeletedFromFilesResponse>(`/api/v1/projects/${id}`, { method: 'DELETE' });
        await queryClient.invalidateQueries({ queryKey: queryKeys.projects.all });
        toasts.success(deletedText('Project deleted successfully!', 'project', owedBy));
        return true;
      } catch (err) {
        const message = apiErrorMessage(err, 'Failed to delete project');
        console.error('injectProsperoProjects: delete error', { error: message, projectId: id });
        toasts.error(message);
        return false;
      }
    },
  };
}
