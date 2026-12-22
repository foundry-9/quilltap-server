/**
 * `injectProjects`: the one read of the project list (`GET /api/v1/projects`),
 * and `injectCreateProject`. The port of `lib/hooks/use-projects.ts`.
 *
 * Keyed by `queryKeys.projects.list()`, which the `projects` realtime topic
 * sweeps, so a project created, renamed or deleted anywhere refreshes the
 * Prospero list and every project picker. Callers type the row and narrow
 * with `select`.
 */

import { inject } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { EntityRow } from '@/lib/query/entity-lists';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectFixedListQuery, type EntityListOptionsInput } from './entity-list';
import { DataFeedback } from './feedback';

const unwrapProjects = <P>(data: { projects?: P[] }) => data.projects;

export function injectProjects<P = EntityRow, R = P[]>(options?: EntityListOptionsInput<P, R>) {
  return injectFixedListQuery<{ projects?: P[] }, P, R>(
    { queryKey: queryKeys.projects.list(), url: '/api/v1/projects', unwrap: unwrapProjects },
    options,
  );
}

/**
 * Create a project (`POST /api/v1/projects`) and re-read every project list.
 * Reports the outcome through {@link DataFeedback}; resolves the new project,
 * or null on failure. Call it in an injection context.
 */
export function injectCreateProject<P = EntityRow>() {
  const queryClient = inject(QueryClient);
  const feedback = inject(DataFeedback);
  return async (name: string, description: string | null): Promise<P | null> => {
    try {
      const data = await apiFetch<{ project: P }>('/api/v1/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description }),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects.lists });
      feedback.success('Project created successfully!');
      return data.project;
    } catch (err) {
      const errorMsg = apiErrorMessage(err, 'Failed to create project');
      console.error('injectCreateProject: create error', { error: errorMsg });
      feedback.error(errorMsg);
      return null;
    }
  };
}
